// B4: the paste-a-link form (markup moved out of LiveTvPage.jsx unchanged). Called as a plain function, not
// as <LinkForm/>, so the page's element tree (and every test that walks it) is exactly what it was.
export function renderLinkForm({
  pasteOpen, setPasteOpen, handleLoadLink, pasteText, setPasteText, pasteError, setPasteError,
}) {
  return (
    <form className={`ltv-paste${pasteOpen ? ' is-open' : ''}`} onSubmit={handleLoadLink} noValidate>
      <button
        type="button"
        className="ltv-action-btn ltv-paste-toggle"
        aria-expanded={pasteOpen}
        aria-controls="ltv-paste-body"
        onClick={() => setPasteOpen((o) => !o)}
      >
        Paste a link
      </button>
      <div className="ltv-paste-body" id="ltv-paste-body">
        <label className="ltv-sr-only" htmlFor="ltv-paste-input">Paste a YouTube video or live link</label>
        <input
          id="ltv-paste-input"
          type="text"
          className="ltv-paste-input"
          placeholder="Paste a YouTube video or live link"
          value={pasteText}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={pasteError !== false}
          aria-describedby={pasteError ? 'ltv-paste-error' : undefined}
          onChange={(e) => { setPasteText(e.target.value); setPasteError(false); }}
        />
        <button type="submit" className="ltv-action-btn primary ltv-paste-submit">Load video</button>
      </div>
      {pasteError ? (
        <p className="ltv-paste-error" id="ltv-paste-error" role="alert">{pasteError === 'channel' ? 'Paste the link of one video or live stream, not a channel page.' : "That doesn't look like a YouTube link."}</p>
      ) : null}
    </form>
  );
}
