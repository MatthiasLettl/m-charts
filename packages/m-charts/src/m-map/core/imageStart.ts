/** Views that change in every frame need no image. */
const START_DELAY_MS = 24;
/** Changes this close to each other belong together, such as the ones of a wheel. On a slow GPU their frames take longer than the delay above. */
const SERIES_MS = 120;

/** Tells when it is time to draw an image of all marks. */
export class ImageStart {
  private changedAt = -Infinity;

  /** Resolves when no other change seems to follow the one that needs an image now. */
  wait(): Promise<void> {
    const at = performance.now();
    const delayMs = at - this.changedAt < SERIES_MS ? SERIES_MS : START_DELAY_MS;
    this.changedAt = at;
    return new Promise((resolve) => { setTimeout(resolve, delayMs); });
  }

  /** Call it when an image is done. The next one can start soon, since it is for something else. */
  finish(): void {
    this.changedAt = -Infinity;
  }
}
