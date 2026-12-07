import { ref, computed, type Ref, type ComputedRef } from 'vue';
import { useObjectiveRouteLayout } from './useObjectiveRouteLayout';

export interface RouteGraphReactorStore {
  setReactorState: (state: any) => void;
}

export interface RouteGraphData {
  nodes: any[];
  links: any[];
}

export interface ScaledGraphLink {
  x1: string;
  y1: string;
  x2: string;
  y2: string;
}

export interface UseObjectiveRouteGraphOptions {
  uiStore: RouteGraphReactorStore;
  graph: Ref<RouteGraphData>;
  selectedObjId: Ref<string | null>;
  reloadData: () => Promise<void>;
}

export interface UseObjectiveRouteGraphReturn {
  currentRouteMap: Ref<any | null>;
  excludedNodes: Ref<string[]>;
  containerRef: Ref<HTMLDivElement | null>;
  draggingNodeId: Ref<string | null>;
  graphNodesScaled: ComputedRef<any[]>;
  graphLinksScaled: ComputedRef<ScaledGraphLink[]>;
  startDrag: (event: MouseEvent, nodeId: string) => void;
  onDragMove: (event: MouseEvent) => void;
  stopDrag: () => void;
  getNodeCoords: (id: string) => { x: number; y: number } | null;
  cleanupDrag: () => void;
  loadRouteMap: (id: string) => Promise<void>;
  toggleNodeExclusion: (nodeId: string) => void;
  approveRoute: () => Promise<void>;
  modifyRoute: () => Promise<void>;
  declineRoute: () => Promise<void>;
}

export function useObjectiveRouteGraph(
  options: UseObjectiveRouteGraphOptions
): UseObjectiveRouteGraphReturn {
  const { uiStore, graph, selectedObjId, reloadData } = options;
  const routeLayout = useObjectiveRouteLayout();

  const currentRouteMap = ref<any | null>(null);
  const excludedNodes = ref<string[]>([]);

  const startDrag = (event: MouseEvent, nodeId: string) => {
    routeLayout.startDrag(event, nodeId);
  };

  const onDragMove = (event: MouseEvent) => {
    routeLayout.onDragMove(event, currentRouteMap.value);
  };

  const stopDrag = () => {
    routeLayout.stopDrag();
  };

  const getNodeCoords = (id: string) => {
    return routeLayout.getNodeCoords(id, currentRouteMap.value);
  };

  const graphNodesScaled = computed(() => {
    if (!graph.value.nodes || graph.value.nodes.length === 0) return [];

    const count = graph.value.nodes.length;
    return graph.value.nodes.map((node, index) => {
      const angle = (index * 2 * Math.PI) / count - (Math.PI / 2);
      const radius = count > 1 ? 32 : 0;
      const x = 50 + radius * Math.cos(angle);
      const y = 50 + radius * Math.sin(angle);

      return {
        ...node,
        x,
        y
      };
    });
  });

  const graphLinksScaled = computed(() => {
    if (!graph.value.links || graph.value.links.length === 0) return [];
    const nodes = graphNodesScaled.value;

    return graph.value.links.map(link => {
      const sourceNode = nodes.find(n => n.id === link.source);
      const targetNode = nodes.find(n => n.id === link.target);
      if (!sourceNode || !targetNode) return null;
      return {
        x1: `${sourceNode.x}%`,
        y1: `${sourceNode.y}%`,
        x2: `${targetNode.x}%`,
        y2: `${targetNode.y}%`
      };
    }).filter(Boolean) as ScaledGraphLink[];
  });

  const loadRouteMap = async (id: string) => {
    if (window.api && window.api.objectiveGenerateRouteMap) {
      uiStore.setReactorState('route_generation');
      try {
        const rm: unknown = await window.api.objectiveGenerateRouteMap(id);
        if (
          typeof rm === 'object' &&
          rm !== null &&
          'nodes' in rm &&
          'edges' in rm &&
          Array.isArray(rm.nodes) &&
          Array.isArray(rm.edges)
        ) {
          routeLayout.applyRouteLayout(rm.nodes, rm.edges);
          currentRouteMap.value = rm;
        } else {
          currentRouteMap.value = null;
        }
        excludedNodes.value = [];
      } catch (err) {
        console.error("Failed to generate route map:", err);
        currentRouteMap.value = null;
      } finally {
        uiStore.setReactorState('idle');
      }
    }
  };

  const toggleNodeExclusion = (nodeId: string) => {
    if (excludedNodes.value.includes(nodeId)) {
      excludedNodes.value = excludedNodes.value.filter(nId => nId !== nodeId);
    } else {
      excludedNodes.value.push(nodeId);
    }
  };

  const getOrderChanges = () => {
    if (!currentRouteMap.value || !Array.isArray(currentRouteMap.value.nodes)) return [];
    return currentRouteMap.value.nodes
      .filter((n: any) => n.type === 'DECISION' && typeof n.execution_weight === 'number')
      .map((n: any) => ({ id: n.id, weight: n.execution_weight }));
  };

  const approveRoute = async () => {
    if (!selectedObjId.value || !window.api) return;
    try {
      await window.api.objectiveApproveRoute({
        objectiveId: selectedObjId.value,
        changes: {
          excludedNodes: excludedNodes.value,
          order: getOrderChanges()
        }
      });
      currentRouteMap.value = null;
      excludedNodes.value = [];
      await reloadData();
    } catch (err) {
      console.error("Failed to approve route:", err);
    }
  };

  const modifyRoute = async () => {
    if (!selectedObjId.value || !window.api) return;
    try {
      await window.api.objectiveModifyRoute({
        objectiveId: selectedObjId.value,
        changes: {
          excludedNodes: excludedNodes.value,
          order: getOrderChanges()
        }
      });
      await loadRouteMap(selectedObjId.value);
      await reloadData();
    } catch (err) {
      console.error("Failed to modify route:", err);
    }
  };

  const declineRoute = async () => {
    if (!selectedObjId.value || !window.api) return;
    try {
      await window.api.objectiveDeclineRoute({
        objectiveId: selectedObjId.value
      });
      currentRouteMap.value = null;
      excludedNodes.value = [];
      await reloadData();
    } catch (err) {
      console.error("Failed to decline route:", err);
    }
  };

  return {
    currentRouteMap,
    excludedNodes,
    containerRef: routeLayout.containerRef,
    draggingNodeId: routeLayout.draggingNodeId,
    graphNodesScaled,
    graphLinksScaled,
    startDrag,
    onDragMove,
    stopDrag,
    getNodeCoords,
    cleanupDrag: routeLayout.cleanupDrag,
    loadRouteMap,
    toggleNodeExclusion,
    approveRoute,
    modifyRoute,
    declineRoute
  };
}
