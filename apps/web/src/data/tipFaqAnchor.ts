/**
 * The anchor the tip surfaces deep-link to (UNS-219): /faq#tipping, the
 * "When I tip an artist, where does the money go?" question. Lives apart from faq.ts so
 * importing it doesn't bundle the FAQ copy; faq.ts checks the question still carries it.
 */
export const TIP_FAQ_ANCHOR = 'tipping';
