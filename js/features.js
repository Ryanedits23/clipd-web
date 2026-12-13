// Feature flags. The automatic editing workflow (formats, mixes, variations, auto hooks/captions/effects,
// one-click restyles and the edit-by-chat assistant) is removed from the app: imports run the
// Viral Clip Finder and every clip is edited by hand in the Manual Editor, with optional AI Assist.
// The flag is fixed at false; there is no setting or override that turns the automatic editor back on.
export const FEATURES = Object.freeze({ autoEdit: false });
