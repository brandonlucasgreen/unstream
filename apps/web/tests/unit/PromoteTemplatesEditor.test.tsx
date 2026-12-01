// @vitest-environment jsdom
// "What to say" on the Promote page, and image credits in it (2026-12-01): Unstream's wording
// carries the credit line only for an account the server says has credits, the artist's own
// templates get it with one click rather than silently, and a preview says when there's no credit
// to print rather than looking broken.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { PromoteTemplatesEditor } from 'src/components/PromoteTemplatesEditor';
import { CREDIT_LINE, type TemplateRelease } from '../../../../api/shared/autopost-templates';

const release: TemplateRelease = {
  title: 'Ruined Castle', slug: 'ruined-castle', releaseType: 'album', releaseDate: '2024-06-01', datePrecision: 'day',
  sources: [{ platform: 'bandcamp', offers: [] }],
};

const renderEditor = (props: Partial<Parameters<typeof PromoteTemplatesEditor>[0]> = {}) => {
  const onChange = vi.fn();
  render(
    <PromoteTemplatesEditor
      templates={{}}
      kindsOff={[]}
      previewRelease={release}
      artist={{ name: 'Kid Lightbulbs', slug: 'kid-lightbulbs' }}
      takesTips={false}
      onChange={onChange}
      {...props}
    />,
  );
  return onChange;
};

const box = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;

describe('PromoteTemplatesEditor image credits', () => {
  afterEach(cleanup);

  it('shows Unstream’s wording without the credit line while the server says the account has no credits', () => {
    renderEditor();
    expect(box('From the archives, template 1').value).not.toContain('{credit}');
    expect(screen.queryByText('Add the credit line to them')).toBeNull();
  });

  it('shows the credit line in full for a non-admin once the server says yes, and previews the credit', () => {
    renderEditor({ imageCredits: true, previewCredits: { cover: 'Cover art by Jane Doe', photo: null } });
    const first = box('From the archives, template 1');
    expect(first.value.endsWith(CREDIT_LINE)).toBe(true);
    // Tall enough that the credit line isn't hidden below the box's edge.
    expect(first.rows).toBeGreaterThanOrEqual(first.value.split('\n').length);
    expect(screen.getAllByText(/Cover art by Jane Doe/).length).toBeGreaterThan(0);
  });

  it('says the credit line is left out when there’s no credit yet, rather than looking broken', () => {
    renderEditor({ imageCredits: true, previewCredits: { cover: null, photo: null } });
    expect(screen.getAllByText(/No credit set yet, so the credit line is left out/).length).toBeGreaterThan(0);
  });

  it('lists the facts posts can use, with what each says for the newest release, and {credit} only with credits', () => {
    renderEditor();
    expect(screen.getByText('Facts your posts can use')).toBeTruthy();
    expect(screen.getByText('{where}')).toBeTruthy();
    expect(screen.getByText('Now: Ruined Castle')).toBeTruthy();
    expect(screen.queryByText('{credit}')).toBeNull();
    cleanup();

    renderEditor({ imageCredits: true, previewCredits: { cover: 'Cover art by Jane Doe', photo: null } });
    expect(screen.getAllByText('{credit}').length).toBeGreaterThan(0);
    expect(screen.getByText('Now: Cover art by Jane Doe')).toBeTruthy();
  });

  it('adds the credit line to all of the artist’s own templates in one click', () => {
    const onChange = renderEditor({
      imageCredits: true,
      templates: { out_now: ['{title} is out now: {link}', 'Already credited.' + CREDIT_LINE], support: ['Support me: {link}'] },
    });
    fireEvent.click(screen.getByText('Add the credit line to them'));
    expect(onChange).toHaveBeenCalledWith({
      kindsOff: [],
      templates: {
        out_now: ['{title} is out now: {link}' + CREDIT_LINE, 'Already credited.' + CREDIT_LINE],
        support: ['Support me: {link}' + CREDIT_LINE],
      },
    });
  });
});
