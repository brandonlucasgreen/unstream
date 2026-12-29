import { headingFontHref, pageStyleCss, type HeadingFont, type PageStyle } from '../../../../api/shared/page-style';

// An artist's own accent color and heading font (the artist plan), as the stylesheet and font link
// they need. It styles whatever carries PAGE_STYLE_CLASS and nothing else, so Unstream's header and
// footer keep Unstream's look. The edge renderers write the same CSS into their own <head>.

export function ArtistStyle({ style, fonts }: {
  style: PageStyle;
  /** Fonts to load, when that's more than the one picked (the Appearance tab shows them all). */
  fonts?: HeadingFont[];
}) {
  const load = fonts ?? (style.headingFont ? [style.headingFont] : []);
  return (
    <>
      {load.map(font => <link key={font} rel="stylesheet" href={headingFontHref(font)} />)}
      <style>{pageStyleCss(style)}</style>
    </>
  );
}
