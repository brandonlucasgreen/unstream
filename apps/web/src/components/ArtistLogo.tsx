import { logoDisplayWidth, type PageLogo } from '../../../../api/shared/page-style';

// An artist's logo where their name would be. The alt text is the name, so an <h1> holding this still
// reads as the artist to a screen reader, and to anyone whose image doesn't load.

export function ArtistLogo({ logo, name }: { logo: PageLogo; name: string }) {
  return (
    <img
      src={logo.url}
      alt={name}
      width={logo.width}
      height={logo.height}
      className="block my-1 h-auto max-w-full"
      style={{ width: logoDisplayWidth(logo) }}
    />
  );
}
