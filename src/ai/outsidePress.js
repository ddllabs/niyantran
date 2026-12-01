/**
 * F510 (CHAT-1): what counts as a press "outside" a popover.
 *
 * The panel closes its model, Focus and history layers on a press outside them. On a phone the model
 * sheet and the history list are portalled to `body`, so they are not inside the layer's own element:
 * a press on a row closed the layer on `mousedown`, the row unmounted, and the click never arrived.
 * A portalled layer carries `data-panel-portal`, and a press anywhere inside one is never outside.
 */
export const PORTAL_ATTR = 'data-panel-portal';

const elementOf = (target) => (target && target.nodeType === 3 ? target.parentElement : target);

/** True when the target is inside a portalled layer (the phone model sheet, the phone history list). */
export function isInsidePortal(target) {
  return Boolean(elementOf(target)?.closest?.(`[${PORTAL_ATTR}]`));
}

/** True when a press on `target` is outside every one of `roots` and outside every portalled layer. */
export function isOutsidePress(target, roots) {
  if (isInsidePortal(target)) return false;
  return !roots.some((root) => root?.contains?.(target));
}
