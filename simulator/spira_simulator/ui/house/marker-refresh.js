export function replaceHouseMarkers(current, next) {
  const focused = current.contains(document.activeElement) ? document.activeElement.id : "";
  const openDetail = CSS.supports("selector(:popover-open)") &&
    current.querySelector(":is(.notice-detail, .planned-detail, #restore-history):popover-open");
  current.replaceWith(next);
  if (openDetail) {
    const detail = document.getElementById(openDetail.id);
    if (detail && (!detail.matches(".planned-detail") || detail.textContent === openDetail.textContent)) {
      detail.showPopover();
    }
  }
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}
