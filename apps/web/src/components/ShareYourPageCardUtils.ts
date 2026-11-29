import qrcode from 'qrcode-generator';

/** The artist page's public address: what goes in a bio, and what the QR code points at. */
export function artistPageUrl(slug: string): string {
  return `https://unstream.stream/a/${slug}`;
}

/** The same address without the scheme, the way it reads on screen and in print. */
export function artistPageDisplayUrl(slug: string): string {
  return `unstream.stream/a/${slug}`;
}

/** Blank modules around the code. Scanners need four; anything less fails on cheap phone cameras. */
const QUIET_ZONE = 4;

/**
 * The QR code for `url` as a standalone SVG document: black modules on a white square, whatever the
 * page's theme, because a scanner needs dark-on-light contrast. Error correction 'M' recovers about
 * 15% damage, enough for a scuffed sticker on a merch table, and keeps an artist page URL at a size
 * a phone reads from arm's length.
 */
export function qrSvg(url: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const size = count + QUIET_ZONE * 2;

  // One path of 1x1 squares, so the file stays small and prints crisp at any size.
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/>` +
    '</svg>'
  );
}

/** A file name for the downloaded code, e.g. `unstream-qr-kid-lightbulbs.png`. */
export function qrFileName(slug: string, extension: 'png' | 'svg'): string {
  return `unstream-qr-${slug}.${extension}`;
}

/** Pixel size of the PNG download: about 10 cm wide at 300 dpi, plenty for a printed sign. */
export const QR_PNG_SIZE = 1200;
