import { pageStyleCss, type PageStyle } from '../../../../api/shared/page-style';

// An artist's own accent color (the artist plan), as the stylesheet it needs. It styles whatever
// carries PAGE_STYLE_CLASS and nothing else, so Unstream's header and footer keep Unstream's look.
// The edge renderers write the same CSS into their own <head>.

export function ArtistStyle({ style }: { style: Pick<PageStyle, 'accentColor'> }) {
  return <style>{pageStyleCss(style)}</style>;
}
