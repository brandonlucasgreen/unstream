// Getting an artist's logo ready to upload, in the browser: empty edges trimmed off, scaled down, and
// re-encoded as a PNG, which keeps its transparency and drops the original's metadata.

/** Three times the room it gets on the page (logoDisplayWidth), so it stays sharp on a phone. */
const MAX_WIDTH = 1000;
const MAX_HEIGHT = 400;
/** A canvas this size is plenty to find the edges on. */
const WORKING_EDGE = 2000;

export interface Box { x: number; y: number; width: number; height: number }

/**
 * The part of an image that isn't transparent, or null when all of it is. Logo files often come with
 * wide empty margins, which would leave the logo itself tiny on the page.
 */
export function visibleBox({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>): Box | null {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 8) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** `source`'s `box` drawn onto a new canvas, scaled down to fit. Never scaled up. */
function draw(source: CanvasImageSource, box: Box, maxWidth: number, maxHeight: number): CanvasRenderingContext2D {
  const scale = Math.min(1, maxWidth / box.width, maxHeight / box.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height);
  return ctx;
}

export interface PreparedLogo {
  /** A PNG data: URL. */
  url: string;
  width: number;
  height: number;
}

/** Throws when the browser can't read the file as an image, or there's nothing to see in it. */
export async function prepareLogo(file: File): Promise<PreparedLogo> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const whole = draw(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, WORKING_EDGE, WORKING_EDGE);
    const box = visibleBox(whole.getImageData(0, 0, whole.canvas.width, whole.canvas.height));
    if (!box) throw new Error('nothing visible');
    const { canvas } = draw(whole.canvas, box, MAX_WIDTH, MAX_HEIGHT);
    return { url: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}
