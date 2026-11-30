// F344 T5: the one seam a streaming transcription provider would replace.
// A transcriber takes a captured piece and a session id and returns the text
// heard in it. The chunked route posts each piece to the factcheck function.
// Silent pieces are sent too (the server skips the provider call) so that the
// session stays alive.

const EXTEND = new Set(['extended', 'insufficient', 'ceiling']);

export function createTranscriber(client) {
  return {
    async transcribe(piece, sessionId, { signal } = {}) {
      const reply = await client.transcribe({
        session_id: sessionId, seq: piece.seq, file: piece.wav, signal,
        pieceNo: piece.pieceNo, posStartS: piece.posStartS, posEndS: piece.posEndS,
        startMs: piece.startMs, overlapMs: piece.overlapMs, videoS: piece.videoS,
      });
      return {
        seq: reply?.seq ?? piece.seq,
        text: typeof reply?.text === 'string' ? reply.text : '',
        secondsLeft: reply?.seconds_left,
        ...(reply?.stored === undefined ? {} : { stored: reply.stored === true }),
        // F480: an open-ended session's totals, present only on its replies.
        ...(typeof reply?.minutes_bought === 'number' ? { minutesBought: reply.minutes_bought } : {}),
        ...(typeof reply?.credits_held === 'number' ? { creditsHeld: reply.credits_held } : {}),
        ...(EXTEND.has(reply?.extend) ? { extend: reply.extend } : {}),
      };
    },
  };
}
