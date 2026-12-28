import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref } from 'vue';
import { setActivePinia, createPinia } from 'pinia';
import { useObjectiveRouteGraph } from './useObjectiveRouteGraph';
import { useObjectives } from './useObjectives';

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onMounted: vi.fn(),
    onUnmounted: vi.fn(),
  };
});

describe('useObjectiveRouteGraph', () => {
  let mockUiStore: { setReactorState: ReturnType<typeof vi.fn<(state: any) => void>> };
  let graph: ReturnType<typeof ref<{ nodes: any[]; links: any[] }>>;
  let selectedObjId: ReturnType<typeof ref<string | null>>;
  let reloadData: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let mockApi: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    setActivePinia(createPinia());
    mockUiStore = {
      setReactorState: vi.fn<(state: any) => void>(),
    };
    graph = ref({ nodes: [], links: [] });
    selectedObjId = ref<string | null>('obj-1');
    reloadData = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    mockApi = {
      objectiveGenerateRouteMap: vi.fn(),
      objectiveApproveRoute: vi.fn().mockResolvedValue({ success: true }),
      objectiveModifyRoute: vi.fn().mockResolvedValue({ success: true }),
      objectiveDeclineRoute: vi.fn().mockResolvedValue({ success: true }),
    };
    (globalThis as any).window = {
      api: mockApi,
    };
    (globalThis as any).requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    (globalThis as any).cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('graphNodesScaled and graphLinksScaled projections', () => {
    it('returns empty arrays when graph has no nodes or links', () => {
      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      expect(routeGraph.graphNodesScaled.value).toEqual([]);
      expect(routeGraph.graphLinksScaled.value).toEqual([]);
    });

    it('projects a single node at center (50, 50) with radius 0', () => {
      graph.value = {
        nodes: [{ id: 'n1', label: 'Primary Objective' }],
        links: [],
      };

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      expect(routeGraph.graphNodesScaled.value).toHaveLength(1);
      expect(routeGraph.graphNodesScaled.value[0]).toEqual({
        id: 'n1',
        label: 'Primary Objective',
        x: 50,
        y: 50,
      });
    });

    it('projects multiple nodes on a radius-32 circle starting at -PI/2 and formats links as percentages', () => {
      graph.value = {
        nodes: [
          { id: 'n0', title: 'Top' },
          { id: 'n1', title: 'Right' },
          { id: 'n2', title: 'Bottom' },
          { id: 'n3', title: 'Left' },
        ],
        links: [
          { source: 'n0', target: 'n1' },
          { source: 'n1', target: 'missing' },
          { source: 'missing', target: 'n2' },
          { source: 'n2', target: 'n3' },
        ],
      };

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      const scaledNodes = routeGraph.graphNodesScaled.value;
      expect(scaledNodes).toHaveLength(4);

      // index 0: angle = -PI/2 => x = 50, y = 18
      expect(scaledNodes[0].x).toBeCloseTo(50, 5);
      expect(scaledNodes[0].y).toBeCloseTo(18, 5);

      // index 1: angle = 0 => x = 82, y = 50
      expect(scaledNodes[1].x).toBeCloseTo(82, 5);
      expect(scaledNodes[1].y).toBeCloseTo(50, 5);

      // index 2: angle = PI/2 => x = 50, y = 82
      expect(scaledNodes[2].x).toBeCloseTo(50, 5);
      expect(scaledNodes[2].y).toBeCloseTo(82, 5);

      // index 3: angle = PI => x = 18, y = 50
      expect(scaledNodes[3].x).toBeCloseTo(18, 5);
      expect(scaledNodes[3].y).toBeCloseTo(50, 5);

      // Links filter out missing endpoints and preserve exact string percentage formatting
      const scaledLinks = routeGraph.graphLinksScaled.value;
      expect(scaledLinks).toHaveLength(2);
      expect(scaledLinks[0]).toEqual({
        x1: `${scaledNodes[0].x}%`,
        y1: `${scaledNodes[0].y}%`,
        x2: `${scaledNodes[1].x}%`,
        y2: `${scaledNodes[1].y}%`,
      });
      expect(scaledLinks[1]).toEqual({
        x1: `${scaledNodes[2].x}%`,
        y1: `${scaledNodes[2].y}%`,
        x2: `${scaledNodes[3].x}%`,
        y2: `${scaledNodes[3].y}%`,
      });
    });
  });

  describe('loadRouteMap and reactor state transitions', () => {
    it('sets reactor state to route_generation, applies layout, resets excludedNodes, and restores idle on success', async () => {
      const mockRouteMap = {
        nodes: [
          { id: 'root', type: 'OBJECTIVE' },
          { id: 'dec-1', type: 'DECISION', execution_weight: 2 },
        ],
        edges: [{ source: 'root', target: 'dec-1' }],
      };
      mockApi.objectiveGenerateRouteMap.mockResolvedValue(mockRouteMap);

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.toggleNodeExclusion('stale-node');
      expect(routeGraph.excludedNodes.value).toEqual(['stale-node']);

      await routeGraph.loadRouteMap('obj-1');

      expect(mockUiStore.setReactorState).toHaveBeenNthCalledWith(1, 'route_generation');
      expect(mockApi.objectiveGenerateRouteMap).toHaveBeenCalledWith('obj-1');
      expect(routeGraph.currentRouteMap.value).toStrictEqual(mockRouteMap);
      // Verify applyRouteLayout assigned x and y coordinates to nodes
      expect(typeof routeGraph.currentRouteMap.value.nodes[0].x).toBe('number');
      expect(typeof routeGraph.currentRouteMap.value.nodes[0].y).toBe('number');
      expect(routeGraph.excludedNodes.value).toEqual([]);
      expect(mockUiStore.setReactorState).toHaveBeenNthCalledWith(2, 'idle');
    });

    it('sets currentRouteMap to null and restores reactor state to idle when objectiveGenerateRouteMap throws', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockApi.objectiveGenerateRouteMap.mockRejectedValue(new Error('IPC failure'));

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });
      routeGraph.currentRouteMap.value = { nodes: [], edges: [] };

      await routeGraph.loadRouteMap('obj-1');

      expect(mockUiStore.setReactorState).toHaveBeenNthCalledWith(1, 'route_generation');
      expect(routeGraph.currentRouteMap.value).toBeNull();
      expect(mockUiStore.setReactorState).toHaveBeenNthCalledWith(2, 'idle');
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('toggleNodeExclusion and route mutations (approveRoute, modifyRoute, declineRoute)', () => {
    it('toggles node IDs in and out of excludedNodes', () => {
      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.toggleNodeExclusion('n-1');
      routeGraph.toggleNodeExclusion('n-2');
      expect(routeGraph.excludedNodes.value).toEqual(['n-1', 'n-2']);

      routeGraph.toggleNodeExclusion('n-1');
      expect(routeGraph.excludedNodes.value).toEqual(['n-2']);
    });

    it('approveRoute sends excludedNodes and DECISION execution_weight order changes, clears state, and reloads data', async () => {
      const callOrder: string[] = [];
      mockApi.objectiveApproveRoute.mockImplementation(async () => {
        callOrder.push('approveRouteIPC');
      });
      reloadData.mockImplementation(async () => {
        callOrder.push('reloadData');
      });

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.currentRouteMap.value = {
        nodes: [
          { id: 'obj-node', type: 'OBJECTIVE', execution_weight: 10 },
          { id: 'dec-1', type: 'DECISION', execution_weight: 3 },
          { id: 'dec-no-weight', type: 'DECISION' },
          { id: 'dec-2', type: 'DECISION', execution_weight: 7 },
        ],
        edges: [],
      };
      routeGraph.toggleNodeExclusion('dec-1');

      await routeGraph.approveRoute();

      expect(mockApi.objectiveApproveRoute).toHaveBeenCalledWith({
        objectiveId: 'obj-1',
        changes: {
          excludedNodes: ['dec-1'],
          order: [
            { id: 'dec-1', weight: 3 },
            { id: 'dec-2', weight: 7 },
          ],
        },
      });
      expect(routeGraph.currentRouteMap.value).toBeNull();
      expect(routeGraph.excludedNodes.value).toEqual([]);
      expect(callOrder).toEqual(['approveRouteIPC', 'reloadData']);
    });

    it('modifyRoute sends payload, reloads routeMap first, and then calls reloadData', async () => {
      const callOrder: string[] = [];
      mockApi.objectiveModifyRoute.mockImplementation(async () => {
        callOrder.push('modifyRouteIPC');
      });
      mockApi.objectiveGenerateRouteMap.mockImplementation(async () => {
        callOrder.push('generateRouteMapIPC');
        return { nodes: [], edges: [] };
      });
      reloadData.mockImplementation(async () => {
        callOrder.push('reloadData');
      });

      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.currentRouteMap.value = {
        nodes: [{ id: 'dec-5', type: 'DECISION', execution_weight: 5 }],
        edges: [],
      };
      routeGraph.toggleNodeExclusion('dec-5');

      await routeGraph.modifyRoute();

      expect(mockApi.objectiveModifyRoute).toHaveBeenCalledWith({
        objectiveId: 'obj-1',
        changes: {
          excludedNodes: ['dec-5'],
          order: [{ id: 'dec-5', weight: 5 }],
        },
      });
      expect(callOrder).toEqual(['modifyRouteIPC', 'generateRouteMapIPC', 'reloadData']);
    });

    it('declineRoute sends objectiveId, clears currentRouteMap and excludedNodes, and calls reloadData', async () => {
      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.currentRouteMap.value = { nodes: [], edges: [] };
      routeGraph.toggleNodeExclusion('dec-1');

      await routeGraph.declineRoute();

      expect(mockApi.objectiveDeclineRoute).toHaveBeenCalledWith({
        objectiveId: 'obj-1',
      });
      expect(routeGraph.currentRouteMap.value).toBeNull();
      expect(routeGraph.excludedNodes.value).toEqual([]);
      expect(reloadData).toHaveBeenCalledTimes(1);
    });

    it('no-ops approveRoute, modifyRoute, and declineRoute when selectedObjId is null', async () => {
      selectedObjId.value = null;
      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      await routeGraph.approveRoute();
      await routeGraph.modifyRoute();
      await routeGraph.declineRoute();

      expect(mockApi.objectiveApproveRoute).not.toHaveBeenCalled();
      expect(mockApi.objectiveModifyRoute).not.toHaveBeenCalled();
      expect(mockApi.objectiveDeclineRoute).not.toHaveBeenCalled();
    });
  });

  describe('drag-handler forwarding', () => {
    it('forwards startDrag, onDragMove, stopDrag, getNodeCoords, and cleanupDrag with currentRouteMap', () => {
      const routeGraph = useObjectiveRouteGraph({
        uiStore: mockUiStore,
        graph,
        selectedObjId,
        reloadData,
      });

      routeGraph.currentRouteMap.value = {
        nodes: [{ id: 'node-a', x: 25, y: 40 }],
        edges: [],
      };
      routeGraph.containerRef.value = {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 200,
          height: 100,
        }),
      } as unknown as HTMLDivElement;

      expect(routeGraph.getNodeCoords('node-a')).toEqual({ x: 25, y: 40 });
      expect(routeGraph.getNodeCoords('non-existent')).toBeNull();

      routeGraph.startDrag({ clientX: 0, clientY: 0 } as MouseEvent, 'node-a');
      expect(routeGraph.draggingNodeId.value).toBe('node-a');

      routeGraph.onDragMove({ clientX: 100, clientY: 60 } as MouseEvent);
      expect(routeGraph.getNodeCoords('node-a')).toEqual({ x: 50, y: 60 });

      routeGraph.stopDrag();
      expect(routeGraph.draggingNodeId.value).toBeNull();

      expect(() => routeGraph.cleanupDrag()).not.toThrow();
    });
  });

  describe('useObjectives() public return contract preservation', () => {
    it('preserves all 51 previous public properties and exposes the 6 diagnostics status/error fields', () => {
      const api = useObjectives();
      const expectedKeys = [
        'uiStore',
        'settingsStore',
        'safeSlice',
        'activeSection',
        'objectives',
        'decisions',
        'graph',
        'predictionNodes',
        'coherenceHistory',
        'currentRouteMap',
        'excludedNodes',
        'selectedObjId',
        'isRollingBack',
        'showRollbackDialog',
        'rollbackResult',
        'containerRef',
        'draggingNodeId',
        'hasDraftObjective',
        'startDrag',
        'onDragMove',
        'stopDrag',
        'getNodeCoords',
        'entropyState',
        'entropyColorClass',
        'stabilityBadgeClass',
        'toggleAutoApprove',
        'showCreateForm',
        'onObjectiveCreated',
        'selectedObj',
        'completedCount',
        'avgProgress',
        'systemHealthIndex',
        'filterDecisionsForSelected',
        'graphNodesScaled',
        'graphLinksScaled',
        'loadData',
        'toggleNodeExclusion',
        'approveRoute',
        'modifyRoute',
        'declineRoute',
        'openRollbackDialog',
        'closeRollbackDialog',
        'confirmRollback',
        'selectObjective',
        'decomposeObjective',
        'approveDraft',
        'pendingDraftsByObjectiveId',
        'isDecomposing',
        'isApprovingDraft',
        'updateOutcomeValue',
        'toggleRiskActive',
      ];
      const diagnosticKeys = [
        'entropyStatus',
        'entropyError',
        'coherenceStatus',
        'coherenceError',
        'predictionsStatus',
        'predictionsError',
      ];

      const actualKeys = Object.keys(api);
      expect(actualKeys).toEqual(expect.arrayContaining([...expectedKeys, ...diagnosticKeys]));
    });
  });
});
