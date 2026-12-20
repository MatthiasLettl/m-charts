import { useCallback, useSyncExternalStore } from 'react';
import type { StreamingViewportController } from '@matthiaslettl/m-charts/plot-engine';

export function StreamingViewportControls({ controller }: {
  controller: StreamingViewportController<unknown> | null;
}) {
  const subscribe = useCallback((notify: () => void) => {
    if (controller === null) return () => {};
    const stopFollowing = controller.on('followingchange', notify);
    const stopBounds = controller.on('boundschange', notify);
    return () => { stopFollowing(); stopBounds(); };
  }, [controller]);
  const read = useCallback(() => JSON.stringify({
    following: controller?.getViewportFollowing() ?? false,
    bounds: controller?.getBounds(),
  }), [controller]);
  const snapshot = JSON.parse(useSyncExternalStore(subscribe, read)) as { following: boolean; bounds?: unknown };
  if (controller === null) return null;
  return (
    <section
      className="control-section streaming-viewport-controls"
      data-bounds={JSON.stringify(snapshot.bounds)}
      data-following={snapshot.following}
      data-testid="streaming-viewport-controls"
    >
      <div className="control-section-heading-row">
        <h2>Live viewport</h2>
        <span className="route-viewport-group-label" role="status">
          {snapshot.following ? 'Following data' : 'Viewport paused'}
        </span>
      </div>
      <div className="route-focus-controls">
        <button type="button" onClick={() => controller.fitViewport()}>Fit once</button>
        <button
          type="button"
          onClick={() => controller.setViewportFollowing(!controller.getViewportFollowing())}
        >
          {snapshot.following ? 'Pause following' : 'Resume following'}
        </button>
      </div>
    </section>
  );
}
