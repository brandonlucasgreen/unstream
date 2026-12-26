export interface ArtistPagePayload {
  artist: {
    id: string;
    slug: string;
    name: string;
    imageUrl: string | null;
    matchConfidence: 'verified' | 'unverified' | 'claimed';
    country: string | null;
    countryCode: string | null;
    city: string | null;
  };
  profile: {
    bio: string | null;
    customImageUrl: string | null;
    /** Who took the artist's photo, as they wrote it. Absent in payloads cached before it existed. */
    imageCredit?: string | null;
    featuredEmbed: string | null;
    verifiedAt: string | null;
  } | null;
  /**
   * UNS-221: the artist's links grouped into page sections, in the artist's own section
   * order resolved server-side. Legacy `links` + `socialLinks` below stay for older clients
   * (the Mac app); new renderers should read the groups.
   */
  linkGroups?: Array<{
    section: 'patronage' | 'bio' | 'featured' | 'marketplaces' | 'official' | 'social';
    links: Array<{
      platform: string;
      url: string;
      displayName: string | null;
      payoutPercent: string | null;
      bandcampFriday: boolean;
    }>;
    // Positions in this section's own `links` array which a horizontal divider is drawn above.
    dividerIndexes: number[];
  }>;
  /** The resolved section order (bio/featured/patronage/marketplaces/social). Older cached
   *  responses omit it — treat a missing value as the default order. */
  sectionOrder?: Array<'patronage' | 'bio' | 'featured' | 'marketplaces' | 'social'>;
  links: Array<{
    platform: string;
    url: string;
    displayName: string | null;
    payoutPercent: string | null;
    bandcampFriday: boolean;
  }>;
  // Indexes into `links` above which the artist placed a horizontal divider.
  // Older cached responses may omit it — treat a missing value as no dividers.
  linkDividers?: number[];
  socialLinks: Array<{
    platform: string;
    url: string;
    displayName: string | null;
  }>;
  // Newest first, capped. Older cached responses omit both — treat as no releases.
  releases?: Array<{
    slug: string;
    title: string;
    releaseType: string;
    releaseDate: string | null;
    datePrecision: string | null;
    status: string;
    artworkUrl: string | null;
    /** A code from api/shared/license.ts. Older cached responses omit it. */
    license?: string | null;
    // Kept per-source (not flattened) so the UI can show *where* a release is available, not
    // just the cheapest price across everywhere it happens to be sold.
    sources: Array<{
      platform: string;
      offers: Array<{ price: number | null; currency: string | null; availability: string }>;
    }>;
  }>;
  /** Total before the cap, so the UI can say how many are not shown. */
  releaseCount?: number;
  bandcampFriday: boolean;
  /** Whether the artist takes tips now, and their open goals. Older cached responses omit it. */
  tips?: { enabled: boolean; goals: TipGoal[] };
  /** Whether the artist's fan-list form shows (they're on the artist plan). Older cached responses omit it. */
  fanList?: boolean;
}

export interface TipGoal {
  id: string;
  title: string;
  targetCents: number;
  raisedCents: number;
  status: 'open' | 'closed';
}