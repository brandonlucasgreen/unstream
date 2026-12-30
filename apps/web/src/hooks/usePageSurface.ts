import type { PageSurface } from '../../../../api/shared/page-style';
import { customPageSurface } from '../customDomain';
import { BADGE_BACKDROP, ICON_SURFACES } from '../utils/colors';
import { usePrefersLightTheme } from './usePrefersLightTheme';

/**
 * What badges and icons on this page are fitted against: the background an artist chose for their
 * own domain, or else the site's light or dark theme.
 */
export function usePageSurface(): { theme: PageSurface['theme']; badgeBackdrop: string; iconSurfaces: readonly string[] } {
  const prefersLight = usePrefersLightTheme();
  const custom = customPageSurface();
  if (custom) return { theme: custom.theme, badgeBackdrop: custom.raised, iconSurfaces: [custom.page, custom.raised] };
  const theme = prefersLight ? 'light' : 'dark';
  return { theme, badgeBackdrop: BADGE_BACKDROP[theme], iconSurfaces: ICON_SURFACES[theme] };
}
