// F491: without the hidden test's keys in the view, the panel is byte for byte what it rendered before F491.
// fixtures/f491-panel-before.json was rendered once from the panel at the commit before F491 (d9380dcc), for every
// view in f491Views.js and every variant (modal, modal muted, side panel). Re-pinned on 2026-12-03 for F549's deliberate
// change of the claim card's foot and the ended bar (only those parts differed), as F536 re-pinned it before.
// F560 removes just the one-minute button from the pinned chooser views.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabaseClient.js', () => ({ supabase: {}, accessToken: async () => null, functionsUrl: () => '' }));
import { FactCheckPanel } from './FactCheckPanel.jsx';
import { F491_VARIANTS, F491_VIEWS } from './f491Views.js';

const noop = () => {};
const before = JSON.parse(readFileSync(new URL('./fixtures/f491-panel-before.json', import.meta.url), 'utf8'));
const render = (v, props) => renderToStaticMarkup(
  <FactCheckPanel view={v} onUnmute={noop} onConfirm={noop} onCancel={noop} onStop={noop} onRetry={noop} onDismiss={noop} onChoose={noop} {...props} />,
);

describe('F491 switch off: the panel renders exactly what it did before', () => {
  it('covers every pinned view and variant', () => {
    expect(Object.keys(before)).toHaveLength(Object.keys(F491_VIEWS()).length * F491_VARIANTS.length);
  });
  for (const [name, v] of Object.entries(F491_VIEWS())) {
    for (const { key, props } of F491_VARIANTS) {
      it(`${name} (${key})`, () => {
        expect(render(v, props)).toBe(before[`${name}/${key}`]);
      });
    }
  }
});
