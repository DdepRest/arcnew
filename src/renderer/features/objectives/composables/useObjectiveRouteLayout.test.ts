import { describe, it, expect } from 'vitest';
import { useObjectiveRouteLayout } from './useObjectiveRouteLayout';

describe('useObjectiveRouteLayout', () => {
  it('centers a single-node graph at x=50, y=50', () => {
    const { applyRouteLayout } = useObjectiveRouteLayout();
    const nodes: any[] = [{ id: 'n1' }];
    applyRouteLayout(nodes, []);
    expect(nodes[0].x).toBe(50);
    expect(nodes[0].y).toBe(50);
  });

  it('assigns finite coordinates to cyclic graphs with no zero-indegree node', () => {
    const { applyRouteLayout } = useObjectiveRouteLayout();
    const nodes: any[] = [{ id: 'a' }, { id: 'b' }];
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'a' }
    ];
    applyRouteLayout(nodes, edges);
    expect(Number.isFinite(nodes[0].x)).toBe(true);
    expect(Number.isFinite(nodes[0].y)).toBe(true);
    expect(Number.isFinite(nodes[1].x)).toBe(true);
    expect(Number.isFinite(nodes[1].y)).toBe(true);
    expect(nodes[0].x).not.toBe(nodes[1].x);
  });

  it('assigns coordinates to disconnected subgraphs alongside a root chain', () => {
    const { applyRouteLayout } = useObjectiveRouteLayout();
    const nodes: any[] = [{ id: 'r1' }, { id: 'r2' }, { id: 'c1' }, { id: 'c2' }];
    const edges = [
      { source: 'r1', target: 'r2' },
      { source: 'c1', target: 'c2' },
      { source: 'c2', target: 'c1' }
    ];
    applyRouteLayout(nodes, edges);
    for (const node of nodes) {
      expect(typeof node.x).toBe('number');
      expect(typeof node.y).toBe('number');
      expect(node.x).toBeGreaterThanOrEqual(10);
      expect(node.x).toBeLessThanOrEqual(90);
    }
  });
});
