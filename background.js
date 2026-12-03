// Listen for messages from content script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'openPopup') {
    // Open the extension popup programmatically
    chrome.action.openPopup();
  }
});

// Default model on install (free, 1M-token context)
const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl:free';

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== 'install') return;
  const { model } = await chrome.storage.sync.get('model');
  if (!model) {
    await chrome.storage.sync.set({ model: DEFAULT_MODEL });
  }
});
