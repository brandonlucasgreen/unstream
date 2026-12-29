// Finding a logo's visible part, so a file with wide empty margins isn't drawn tiny on the page.
import { describe, expect, it } from 'vitest';
import { visibleBox } from 'src/services/logoImage';

function image(width: number, height: number, opaque: Array<[number, number]>) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of opaque) data[(y * width + x) * 4 + 3] = 255;
  return { data, width, height } as Pick<ImageData, 'data' | 'width' | 'height'>;
}

describe('visibleBox', () => {
  it('leaves out transparent margins', () => {
    expect(visibleBox(image(10, 8, [[3, 2], [6, 5]]))).toEqual({ x: 3, y: 2, width: 4, height: 4 });
  });
  it('is the whole of an image with no transparency', () => {
    expect(visibleBox(image(2, 1, [[0, 0], [1, 0]]))).toEqual({ x: 0, y: 0, width: 2, height: 1 });
  });
  it('is null when there is nothing to see', () => {
    expect(visibleBox(image(4, 4, []))).toBeNull();
  });
});
