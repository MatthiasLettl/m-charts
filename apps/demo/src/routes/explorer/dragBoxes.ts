import type { BrushEventBase, PlotGestureEvent } from '@matthiaslettl/m-charts';

import { NOTHING, type Area, type Selection, type SelectionKind } from './selection.ts';

type Geometry = NonNullable<BrushEventBase<unknown, unknown>['cssGeometry']>;
/** In CSS pixels of the plot. */
export type Shape = Exclude<Geometry, { shape: 'axis-range' }>;
export type Rect = Extract<Shape, { shape: 'rectangle' }>['rect'];
export type Point = Extract<Shape, { shape: 'lasso' }>['points'][number];

/** What the page draws over a plot: the box of a running drag, and what is selected. */
export interface DragBoxes {
  readonly drag: { readonly action: 'select' | 'zoom'; readonly shapes: readonly Shape[] } | null;
  /** The area inside the axes. */
  readonly frame: Rect;
  /** Whether the drag is about to replace what is selected. */
  readonly isReplacing: boolean;
  readonly selected: readonly Shape[];
}

/** How one kind of plot turns drags into values, and values into places. */
export interface Places {
  /** Null while the plot has no size. */
  getFrame(): Rect | null;
  /** More than one on a map that shows several copies of the world. */
  place(area: Area): readonly Shape[];
  /** Null when the drag is too short. `outline` follows the pointer from its start. */
  read(drag: { readonly from: Point; readonly outline: readonly Point[] | null; readonly plotId: string; readonly to: Point }): Area | null;
}

const NO_FRAME: Rect = { heightCssPx: 0, widthCssPx: 0, xCssPx: 0, yCssPx: 0 };
const NEXT_POINT_PX = 3;

/** The plots only report drags. Their boxes, and what a selection means, belong to the page. */
export function createDragBoxes({ id, isLasso = () => false, onChange, places, selection }: {
  id: string;
  isLasso?: () => boolean;
  onChange: (boxes: DragBoxes) => void;
  places: Places;
  selection: Selection;
}) {
  let drag: DragBoxes['drag'] = null;
  let running: { kind: SelectionKind; outline: Point[] | null; plotId: string } | null = null;
  const report = () => {
    const { areas, isReplacing } = selection.get();
    onChange({
      drag, frame: places.getFrame() ?? NO_FRAME, isReplacing,
      selected: areas.filter((area) => area.id === id).flatMap(places.place),
    });
  };
  const unsubscribe = selection.subscribe(() => {
    if (running !== null && selection.get() === NOTHING) {
      running = null;
      drag = null;
    }
    report();
  });
  report();
  return {
    dispose: unsubscribe,
    /** The plot moved or shows other values. */
    move: report,
    /** A drag that selects, see gestures.ts. */
    select({ gesture, modifiers, phase, plotId, point, startPoint }: PlotGestureEvent) {
      if (!gesture.endsWith('drag') || point === undefined || startPoint === undefined) return;
      if (phase === 'start') {
        running = plotId === null ? null : {
          kind: modifiers.ctrlKey || modifiers.shiftKey ? 'append' : 'replace', outline: isLasso() ? [startPoint] : null, plotId,
        };
      }
      if (running === null) return;
      const { kind, outline } = running;
      const last = outline?.at(-1);
      if (last !== undefined && Math.hypot(point.xCssPx - last.xCssPx, point.yCssPx - last.yCssPx) >= NEXT_POINT_PX) outline!.push(point);
      const area = phase === 'cancel' ? null : places.read({ from: startPoint, outline, plotId: running.plotId, to: point });
      const shapes = area === null ? [] : places.place(area);
      const isOver = phase === 'cancel' || phase === 'commit';
      drag = isOver || shapes.length === 0 ? null : { action: 'select', shapes };
      if (isOver) running = null;
      report();
      if (area === null) selection.cancel();
      else if (phase === 'commit') selection.commit(area, kind);
      else selection.preview(area, kind);
    },
    /** Follows the brush events of a plot. */
    zoom({ cssGeometry, defaultAction, phase }: Pick<BrushEventBase<unknown, unknown>, 'cssGeometry' | 'defaultAction' | 'phase'>) {
      if (defaultAction !== 'zoom') return;
      const isOver = phase === 'cancel' || phase === 'commit' || cssGeometry === undefined || cssGeometry.shape === 'axis-range';
      drag = isOver ? null : { action: 'zoom', shapes: [cssGeometry] };
      report();
    },
  };
}

export const toRectangle = (left: number, top: number, right: number, bottom: number): Shape => ({
  rect: { heightCssPx: bottom - top, widthCssPx: right - left, xCssPx: left, yCssPx: top }, shape: 'rectangle',
});
