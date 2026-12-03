// F549: the claim card's Copy icon (its tick after a copy) and the ended bar's Download list, run with real state and
// effects (hookHarness.js). The B1 rules hold: confirmations go to the shared status node through `say`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, elements } from '../hookHarness.js';

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal()), ...harness.patch() }));
const { CopyClaimButton, DownloadMenu, CLAIM_EXPORT_TEXT } = await import('./ClaimExport.jsx');
const { CopyIcon, DoneIcon } = await import('./cardIcons.jsx');

const all = (out) => [...elements(out)];
const button = (out, key) => all(out).find((e) => e.type === 'button' && e.props['data-fc'] === key);

beforeEach(() => {
  harness.reset();
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('CopyClaimButton', () => {
  const copy = (props) => harness.render(CopyClaimButton, props);
  it('puts the block on the clipboard and tells the shared status node', async () => {
    const say = vi.fn();
    await button(copy({ text: () => 'the block', say }), 'copy-claim').props.onClick();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('the block');
    expect(say).toHaveBeenCalledWith(CLAIM_EXPORT_TEXT.copied);
  });
  it('every press tells it again, so a repeated identical message can be announced again', async () => {
    const say = vi.fn();
    const props = { text: () => 'x', say };
    await button(copy(props), 'copy-claim').props.onClick();
    await button(copy(props), 'copy-claim').props.onClick();
    expect(say).toHaveBeenCalledTimes(2);
  });
  it('a refused clipboard, none at all, or a throw gives a plain message, no tick, and does not throw', async () => {
    const say = vi.fn();
    navigator.clipboard.writeText.mockRejectedValue(new Error('denied'));
    await button(copy({ text: () => 'x', say }), 'copy-claim').props.onClick();
    vi.stubGlobal('navigator', {});
    await button(copy({ text: () => 'x', say }), 'copy-claim').props.onClick();
    await button(copy({ text: () => { throw new Error('build'); }, say }), 'copy-claim').props.onClick();
    expect(say.mock.calls.map((c) => c[0])).toEqual([CLAIM_EXPORT_TEXT.copyFailed, CLAIM_EXPORT_TEXT.copyFailed, CLAIM_EXPORT_TEXT.copyFailed]);
    expect(all(copy({ text: () => 'x', say })).some((e) => e.type === DoneIcon)).toBe(false);
  });
  it('without a shared node (say not given) pressing is harmless', async () => {
    await expect(button(copy({ text: () => 'x' }), 'copy-claim').props.onClick()).resolves.not.toThrow();
  });
  it('is an icon whose name is its label; after a copy it shows a tick and "Copied", then the copy icon again', async () => {
    vi.useFakeTimers();
    const props = { text: () => 'x', label: 'Copy this claim: x' };
    let out = copy(props);
    expect(button(out, 'copy-claim').props['aria-label']).toBe('Copy this claim: x');
    expect(button(out, 'copy-claim').props.title).toBe('Copy');
    expect(all(out).some((e) => e.type === CopyIcon)).toBe(true);
    await button(out, 'copy-claim').props.onClick();
    out = copy(props);
    expect(all(out).some((e) => e.type === DoneIcon)).toBe(true);
    expect(button(out, 'copy-claim').props.title).toBe('Copied');
    vi.advanceTimersByTime(1500);
    out = copy(props);
    expect(all(out).some((e) => e.type === CopyIcon)).toBe(true);
  });
});

describe('DownloadMenu', () => {
  const props = (over = {}) => ({
    say: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    buildPdf: vi.fn((includeTranscript) => ({ title: 't', includeTranscript })),
    buildText: vi.fn(() => ({ name: 'f.txt', text: 'x' })),
    withTranscript: true,
    ...over,
  });
  const list = (out) => all(out).find((e) => e.props?.className === 'fc-dl-list');
  it('is closed until Download is pressed, and Download says so', () => {
    const p = props();
    let out = harness.render(DownloadMenu, p);
    expect(button(out, 'download').props['aria-expanded']).toBe(false);
    expect(list(out).props.hidden).toBe(true);
    button(out, 'download').props.onClick();
    out = harness.render(DownloadMenu, p);
    expect(button(out, 'download').props['aria-expanded']).toBe(true);
    expect(list(out).props.hidden).toBe(false);
    expect(button(out, 'download').props['aria-controls']).toBe(list(out).props.id);
  });
  it('builds the PDF with or without the transcript, saves it, says so and closes', async () => {
    for (const [key, withLines] of [['pdf-transcript', true], ['pdf', false]]) {
      harness.reset();
      const p = props();
      let out = harness.render(DownloadMenu, p);
      button(out, 'download').props.onClick();
      out = harness.render(DownloadMenu, p);
      await button(out, key).props.onClick();
      expect(p.buildPdf).toHaveBeenCalledWith(withLines);
      expect(p.save).toHaveBeenCalledWith({ title: 't', includeTranscript: withLines });
      expect(p.say).toHaveBeenCalledWith(CLAIM_EXPORT_TEXT.pdfDone);
      out = harness.render(DownloadMenu, p);
      expect(list(out).props.hidden).toBe(true);
    }
  });
  it('a failed PDF is said, never thrown', async () => {
    const p = props({ save: vi.fn().mockRejectedValue(new Error('no')) });
    await button(harness.render(DownloadMenu, p), 'pdf').props.onClick();
    expect(p.say).toHaveBeenCalledWith(CLAIM_EXPORT_TEXT.pdfFailed);
  });
  it('the text file is built only when chosen and is said', () => {
    const p = props();
    const out = harness.render(DownloadMenu, p);
    expect(p.buildText).not.toHaveBeenCalled();
    vi.stubGlobal('document', undefined);
    button(out, 'export').props.onClick();
    expect(p.buildText).toHaveBeenCalledTimes(1);
    expect(p.say).toHaveBeenCalledTimes(1);
  });
  it('without a transcript there is one plain PDF item', () => {
    const out = harness.render(DownloadMenu, props({ withTranscript: false }));
    expect(button(out, 'pdf-transcript')).toBeUndefined();
    expect(button(out, 'pdf').props.children).toBe('PDF');
  });
  it('Escape closes it and is not passed on', () => {
    const p = props();
    let out = harness.render(DownloadMenu, p);
    button(out, 'download').props.onClick();
    out = harness.render(DownloadMenu, p);
    const stop = vi.fn();
    all(out).find((e) => e.props?.className === 'fc-dl').props.onKeyDown({ key: 'Escape', stopPropagation: stop });
    out = harness.render(DownloadMenu, p);
    expect(stop).toHaveBeenCalled();
    expect(list(out).props.hidden).toBe(true);
  });
});
