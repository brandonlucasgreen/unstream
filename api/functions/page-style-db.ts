// The artist_page_style table: the colors an artist picked (api/shared/page-style.ts). Reading it
// says nothing about the plan or where they may show; callers check that apart.

import type { SupabaseClient } from '@supabase/supabase-js';
import { pageStyleFromRow, type PageStyle } from '../shared/page-style';

export async function getPageStyle(client: SupabaseClient, artistId: string): Promise<PageStyle> {
  const { data, error } = await client
    .from('artist_page_style')
    .select('accent_color, background_color')
    .eq('artist_id', artistId)
    .maybeSingle();
  if (error) throw new Error(`artist_page_style read failed: ${error.message}`);
  return pageStyleFromRow(data);
}
