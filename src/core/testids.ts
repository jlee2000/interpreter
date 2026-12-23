/**
 * data-testid values. Screens put them on the element named in the comment;
 * end-to-end tests import this object. Add an id here before using it.
 */
export const TID = {
  // Shell
  navConversation: 'nav-conversation', // tab button
  navText: 'nav-text',
  navHistory: 'nav-history',
  navSettings: 'nav-settings',
  screenConversation: 'screen-conversation', // root element of each screen
  screenText: 'screen-text',
  screenHistory: 'screen-history',
  screenSettings: 'screen-settings',
  offlineBanner: 'offline-banner', // visible while navigator.onLine is false
  noKeyNotice: 'no-key-notice', // card shown on a screen that needs a key when none is stored
  noKeyGoSettings: 'no-key-go-settings', // button inside it

  // Conversation
  convStart: 'conv-start', // the one large start/stop control; aria-pressed="true" while running; data-status is the EngineStatus
  convStatus: 'conv-status', // text: Idle, Starting, Listening, Translating, Speaking, Reconnecting
  convModeTwoWay: 'conv-mode-two-way', // aria-pressed
  convModeListen: 'conv-mode-listen',
  convEngineBadge: 'conv-engine-badge', // text contains "Live" or "Standard"; data-engine="live|standard"
  convFallbackBanner: 'conv-fallback-banner', // shown after automatic fallback to Standard
  convError: 'conv-error', // error banner; data-kind is the EngineErrorKind; data-gemini-error or data-mic-error holds the specific kind
  convNotice: 'conv-notice', // non-fatal notice
  convSpeechToggle: 'conv-speech-toggle', // aria-pressed
  convDirectionAuto: 'conv-direction-auto', // aria-pressed
  convDirectionToPartner: 'conv-direction-to-partner',
  convDirectionToHome: 'conv-direction-to-home',
  convEndTurn: 'conv-end-turn',
  convRows: 'conv-rows', // the list
  convRow: 'conv-row', // each row; data-source and data-target hold language codes, data-final="true|false"
  convRowOriginal: 'conv-row-original',
  convRowTranslation: 'conv-row-translation',
  convRowReading: 'conv-row-reading',
  convShow: 'conv-show', // opens the "show to the other person" view
  convShowView: 'conv-show-view', // the full-screen view
  convShowText: 'conv-show-text', // the large partner-language text in it
  convShowClose: 'conv-show-close',
  convClear: 'conv-clear', // clears the rows on screen (history keeps them)

  // Text: shared
  textTabRead: 'text-tab-read', // aria-pressed
  textTabReply: 'text-tab-reply',
  textError: 'text-error', // error banner; data-kind is the GeminiErrorKind

  // Text: Read
  readInput: 'read-input', // textarea
  readPaste: 'read-paste', // "Paste" button (clipboard text or image)
  readFile: 'read-file', // <input type="file" accept="image/*" multiple>
  readImages: 'read-images', // thumbnails container
  readImage: 'read-image', // each thumbnail
  readImageRemove: 'read-image-remove',
  readDropzone: 'read-dropzone', // drag-and-drop target
  readSubmit: 'read-submit',
  readClear: 'read-clear',
  readBusy: 'read-busy', // visible while the request runs
  readResult: 'read-result',
  readGist: 'read-gist',
  readMessage: 'read-message', // each message; data-speaker="them|me|unknown"
  readMessageOriginal: 'read-message-original',
  readMessageEnglish: 'read-message-english',
  readMessageNote: 'read-message-note',
  readReplyToThis: 'read-reply-to-this', // goes to Reply with the thread as context
  explainSheet: 'explain-sheet', // word-by-word gloss
  explainItem: 'explain-item',
  explainClose: 'explain-close',

  // Text: Reply
  replyInput: 'reply-input', // textarea for English
  replyRegisterCasual: 'reply-register-casual', // aria-pressed
  replyRegisterPolite: 'reply-register-polite',
  replyRegisterFormal: 'reply-register-formal',
  replyContext: 'reply-context', // "Using the thread from Read" chip
  replyContextClear: 'reply-context-clear',
  replySubmit: 'reply-submit',
  replyBusy: 'reply-busy',
  replyResult: 'reply-result',
  replyText: 'reply-text', // the reply in the partner language
  replyReading: 'reply-reading',
  replyReadingToggle: 'reply-reading-toggle',
  replyBackTranslation: 'reply-back-translation', // text of the independent back-translation
  replyBackBusy: 'reply-back-busy',
  replyCopy: 'reply-copy', // data-copied="true" briefly after a successful copy
  replyAlternatives: 'reply-alternatives', // button
  replyAlternative: 'reply-alternative', // each alternative; tapping it makes it the reply

  // Settings
  keyInput: 'key-input', // <input type="password">
  keySave: 'key-save',
  keyTest: 'key-test',
  keyClear: 'key-clear',
  keyStatus: 'key-status', // data-state="none|saved|testing|ok|error"; data-kind is the GeminiErrorKind on error
  keyMasked: 'key-masked', // masked form of the stored key, e.g. "AIza…wXyZ"
  settingPartner: 'setting-partner', // <select>
  settingRegister: 'setting-register', // <select>
  settingEngine: 'setting-engine', // <select>
  settingSpeech: 'setting-speech', // switch, aria-checked
  settingReadings: 'setting-readings', // switch, aria-checked
  appVersion: 'app-version',

  // History
  historyList: 'history-list',
  historyEmpty: 'history-empty',
  historyItem: 'history-item', // each session in the list
  historyDetail: 'history-detail',
  historyBack: 'history-back',
  historyExport: 'history-export', // builds Markdown; data-exported="true" after success
  historyExportText: 'history-export-text', // <textarea readonly> holding the Markdown
  historyDelete: 'history-delete',
  historyDeleteAll: 'history-delete-all',
  confirmYes: 'confirm-yes', // in-app confirmation (no window.confirm)
  confirmNo: 'confirm-no',
} as const;

export type TestId = (typeof TID)[keyof typeof TID];
