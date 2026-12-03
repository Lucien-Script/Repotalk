// Hard cap on the length of every AI answer
const MAX_OUTPUT_TOKENS = 1034;

// Files that are not useful as text context (images, fonts, binaries, lockfiles...)
const SKIP_EXTENSIONS = new Set([
  // images and design files
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'icns', 'webp', 'svg', 'avif', 'heic', 'tif', 'tiff', 'ai', 'psd', 'eps', 'sketch', 'fig', 'xcf',
  // fonts
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  // documents
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  // archives and binaries
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war', 'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'lib', 'class', 'pyc', 'wasm', 'dmg', 'iso', 'apk',
  // audio and video
  'mp3', 'mp4', 'wav', 'ogg', 'webm', 'mov', 'avi', 'mkv', 'flac', 'm4a', 'aac',
  // data, models, source maps
  'db', 'sqlite', 'sqlite3', 'pkl', 'pickle', 'pt', 'pth', 'onnx', 'h5', 'npy', 'npz', 'parquet', 'safetensors', 'ckpt', 'map'
]);

const SKIP_FILENAMES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock',
  'poetry.lock', 'Pipfile.lock', 'uv.lock', 'Cargo.lock', 'composer.lock', 'Gemfile.lock', 'go.sum', 'mix.lock', 'pubspec.lock', 'Podfile.lock'
]);

function shouldSkipFile(path) {
  const name = path.split('/').pop();
  if (SKIP_FILENAMES.has(name)) return true;
  if (/\.min\.(js|css|mjs)$/i.test(name)) return true; // minified files
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return SKIP_EXTENSIONS.has(ext);
}

// Catch binary files that slipped through (no/unknown extension)
function looksBinary(text) {
  if (text.includes('\u0000')) return true;
  const sample = text.slice(0, 8000);
  const replacementChars = (sample.match(/\uFFFD/g) || []).length;
  return replacementChars > 20;
}

// Find the element in GitHub's right sidebar to inject before.
// GitHub replaced the old ".BorderGrid-row" layout with a React layout whose
// class names are hashed CSS modules (e.g. "borderGrid__VCnF9i"), so match on prefix.
function findSidebarAnchor() {
  // Legacy layout
  const legacy = document.querySelector('.BorderGrid-row');
  if (legacy) return legacy;

  // Current React layout: sidebar grid, first section is "About"
  const grid = document.querySelector('[class*="borderGrid__"]');
  if (grid && grid.firstElementChild) return grid.firstElementChild;

  // Fallback: visible "About" heading in the sidebar
  const aboutHeading = [...document.querySelectorAll('h2')]
    .find(h => h.textContent.trim() === 'About' && h.offsetParent !== null);
  return aboutHeading?.parentElement || null;
}

// Detect the current branch (old selector no longer exists)
function detectBranch() {
  const refPicker = document.querySelector('#ref-picker-repos-header-ref-selector, button.overview-ref-selector');
  const fromPicker = refPicker?.textContent?.trim();
  if (fromPicker) return fromPicker;

  const legacy = document.querySelector('span.css-truncate-target[data-menu-button]')?.textContent?.trim();
  if (legacy) return legacy;

  // HEAD resolves to the default branch on github.com and raw.githubusercontent.com
  return 'HEAD';
}

// Function to create and inject the chat button
function injectChatButton() {
  const aboutSection = findSidebarAnchor();
  if (!aboutSection) return;

  const chatButton = document.createElement('button');
  chatButton.className = 'repo-talk-button';
  chatButton.innerHTML = `
    <svg height="16" viewBox="0 0 16 16" width="16" class="chat-icon">
      <path d="M8 0C3.58 0 0 3.13 0 7c0 1.75.67 3.37 1.82 4.67.2.23.38.45.58.66L1 15l3.79-1.26c.98.39 2.05.6 3.21.6 4.42 0 8-3.13 8-7s-3.58-7-8-7z"/>
    </svg>
    Chat with Repo
  `;

  aboutSection.parentElement.insertBefore(chatButton, aboutSection);
  chatButton.addEventListener('click', toggleChat);
}

// Global variables to store conversation state
let conversationHistory = [];
let cachedRepoContext = null;
let modelContextSize = 1000000; // Default size, will be updated from popup

// Function to compress repository context using middle-out approach
function compressRepoContext(context) {
  if (!context) return '';
  
  // Calculate if compression is needed
  const contextSize = context.length;
  const maxAllowedSize = Math.floor(0.9 * modelContextSize * 3.5); // 3.5 chars per token approx
  
  if (contextSize <= maxAllowedSize) {
    return context;
  }
  
  // Middle-out compression: keep start and end, compress middle
  const charsToKeep = maxAllowedSize;
  const startChars = Math.floor(charsToKeep * 0.4); // 40% from start
  const endChars = Math.floor(charsToKeep * 0.4); // 40% from end
  
  const start = context.substring(0, startChars);
  const end = context.substring(context.length - endChars);
  
  return `${start}\n...[Compressed ${contextSize - startChars - endChars} characters]...\n${end}`;
}

// Function to update model context size
function updateModelContextSize(size) {
  modelContextSize = size;
  // If we have cached context, check if it needs compression
  if (cachedRepoContext) {
    cachedRepoContext = compressRepoContext(cachedRepoContext);
  }
}

// Function to create and toggle the chat interface
async function toggleChat() {
  let chatContainer = document.querySelector('.chat-container');
  
  if (chatContainer) {
    chatContainer.remove();
    return;
  }

  // Find the injection point in GitHub's UI (right under the chat button)
  const chatButton = document.querySelector('.repo-talk-button');
  const aboutSection = chatButton?.nextElementSibling || findSidebarAnchor();
  if (!aboutSection) {
    console.error('❌ Could not find about section to inject chat');
    return;
  }

  chatContainer = document.createElement('div');
  chatContainer.className = 'chat-container';
  
  chatContainer.innerHTML = `
    <div class="chat-header">
      <span>Chat with Repo</span>
      <div class="chat-header-buttons">
        <button class="settings-button">⚙️</button>
        <button class="close-button">×</button>
      </div>
    </div>
    <div class="chat-messages"></div>
    <div class="chat-input">
      <textarea placeholder="Ask a question about this repository..."></textarea>
      <button>Send</button>
    </div>
  `;
  
  // Insert chat container before the about section
  aboutSection.parentElement.insertBefore(chatContainer, aboutSection);
  
  // Add event listeners
  const closeButton = chatContainer.querySelector('.close-button');
  const sendButton = chatContainer.querySelector('.chat-input button');
  const textarea = chatContainer.querySelector('.chat-input textarea');
  const settingsButton = chatContainer.querySelector('.settings-button');
  
  closeButton.addEventListener('click', toggleChat);
  settingsButton.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'openPopup' });
  });
  
  sendButton.addEventListener('click', () => {
    const message = textarea.value.trim();
    if (message) {
      sendMessage(message);
    }
  });
  
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const message = textarea.value.trim();
      if (message) {
        sendMessage(message);
      }
    }
  });

  // Show loading message while fetching repo context
  const loadingMessage = document.createElement('div');
  loadingMessage.className = 'message assistant loading';
  loadingMessage.textContent = 'Fetching repository content...';
  chatContainer.querySelector('.chat-messages').appendChild(loadingMessage);

  try {
    // Fetch repository context when chat is opened
    cachedRepoContext = await getRepositoryContext();
    // console.log('📚 Repository context cached, size:', cachedRepoContext.length, 'characters');
    loadingMessage.remove();
  } catch (error) {
    console.error('❌ Error fetching repository context:', error);
    loadingMessage.textContent = 'Error: Failed to fetch repository content';
    setTimeout(() => loadingMessage.remove(), 3000);
  }
}

// Listen for messages from the popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'updateModelContextSize') {
    updateModelContextSize(request.contextSize);
    sendResponse({ success: true });
  }
  return true; // Keep the message channel open for async response
});

// Function to send messages to OpenRouter
async function sendMessage(message) {
  const settings = await chrome.storage.sync.get(['apiKey', 'model']);
  if (!settings.apiKey) {
    alert('Please set your OpenRouter API key in the extension settings');
    return;
  }

  const chatMessages = document.querySelector('.chat-messages');
  const textarea = document.querySelector('.chat-input textarea');
  
  // Add user message to chat and history
  appendMessage('user', message);
  conversationHistory.push({ role: 'user', content: message });
  textarea.value = '';

  // Show loading message
  const loadingMessage = document.createElement('div');
  loadingMessage.className = 'message assistant loading';
  loadingMessage.textContent = 'Processing your request...';
  chatMessages.appendChild(loadingMessage);

  try {
    // console.log('🚀 Sending request to OpenRouter API...');
    
    // Sanitize repository context
    const sanitizedContext = cachedRepoContext
      ? cachedRepoContext
          .replace(/[^\x20-\x7E\t\n\r]/g, '') // Keep only printable ASCII, tabs, and line breaks
          .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '') // Remove all control characters except tabs and line breaks
          .replace(/\u0000/g, '') // Remove null bytes
          .replace(/^\uFEFF/, '') // Remove BOM
          .replace(/[\u2018\u2019\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"') // Replace all quote variants
          .replace(/[\u2013\u2014\u2015\u2212]/g, '-') // Replace all dash variants
          .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ') // Replace all space variants
          .replace(/\s+/g, ' ') // Collapse multiple spaces
          .replace(/[^\S\r\n]+/g, ' ') // Replace multiple horizontal spaces with single space
          .replace(/\r?\n\s*\r?\n/g, '\n\n') // Collapse multiple newlines
          .replace(/^\s+|\s+$/gm, '') // Trim each line
          .trim()
      : '';

    // Log the first and last 100 characters of context for debugging
    // console.log('Context preview (first 100):', sanitizedContext.slice(0, 100));
    // console.log('Context preview (last 100):', sanitizedContext.slice(-100));
    
    // Prepare messages array with sanitized context
    let systemMessage = `You are an AI assistant helping with the GitHub repository. Here is the context of the repository: ${sanitizedContext}`;
    
    const messages = [
      { role: 'system', content: systemMessage },
      ...conversationHistory
    ];

    // console.log('📤 Sending messages. Total messages:', messages.length);
    // console.log('System message length:', systemMessage.length);

    const requestBody = {
      model: settings.model || 'nvidia/nemotron-3.5-super-vl:free',
      messages: messages,
      max_tokens: MAX_OUTPUT_TOKENS,
      // Thinking tokens count against max_tokens: turn thinking off so the cap goes to the answer
      reasoning: { effort: 'none' }
    };

    const callOpenRouter = (body) => fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.apiKey}`,
        'HTTP-Referer': 'https://github.com'
      },
      body: JSON.stringify(body)
    });

    let response = await callOpenRouter(requestBody);

    // Some models always think and reject effort "none": retry with minimal thinking
    if (response.status === 400) {
      const errorText = await response.clone().text().catch(() => '');
      if (/reason|effort|thinking/i.test(errorText)) {
        requestBody.reasoning = { effort: 'low', exclude: true };
        response = await callOpenRouter(requestBody);
      }
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      console.error('API Error Details:', errorData);
      throw new Error(`HTTP error! status: ${response.status}, message: ${errorData.error?.message || 'Unknown error'}`);
    }

    const data = await response.json();
    // console.log('🤖 OpenRouter API response:', response);
    
    // Remove loading message
    loadingMessage.remove();
    
    if (data.choices && data.choices[0] && data.choices[0].message) {
      const choice = data.choices[0];
      const assistantMessage = choice.message.content || '';
      if (assistantMessage) {
        appendMessage('assistant', assistantMessage);
        conversationHistory.push({ role: 'assistant', content: assistantMessage });
      }
      // Answer hit the output limit: suggest another model
      if (choice.finish_reason === 'length' || !assistantMessage) {
        appendMessage('notice', 'This answer was too long and got cut off. You can switch to another model in the settings (⚙️ above).');
      }
    } else if (data.error) {
      throw new Error(data.error.message || 'Unknown API error');
    } else {
      throw new Error('Invalid response format from API');
    }
  } catch (error) {
    console.error('❌ OpenRouter API Error:', error);
    loadingMessage.remove();
    appendMessage('error', `Error: ${error.message || 'Failed to get response from AI model'}`);
  }
}

// Function to append messages to the chat
function appendMessage(role, content) {
  const chatMessages = document.querySelector('.chat-messages');
  const messageDiv = document.createElement('div');
  messageDiv.className = `message ${role}`;
  messageDiv.textContent = content;
  chatMessages.appendChild(messageDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Function to get repository context
async function getRepositoryContext() {
  if (cachedRepoContext) {
    return cachedRepoContext;
  }

  const [owner, repo] = window.location.pathname.split('/').filter(Boolean).slice(0, 2);
  if (!owner || !repo) {
    console.error('❌ Could not extract owner/repo from URL');
    return '';
  }

  try {
    // Get default branch from repository page
    const defaultBranch = detectBranch();
    //console.log('📌 Using branch:', defaultBranch);

    const repoContents = await getRepositoryContents(owner, repo, '', defaultBranch);
    
    // Helper function to flatten nested repository contents
    function flattenContents(contents, prefix = '') {
      return Object.entries(contents).flatMap(([path, content]) => {
        if (typeof content === 'object' && content !== null) {
          // This is a directory, recursively flatten its contents
          return flattenContents(content, `${prefix}${path}/`);
        } else {
          // This is a file
          return [`File: ${prefix}${path}\n${content}`];
        }
      });
    }

    // Convert repository contents object to string format, handling nested structure
    const repoContextStr = flattenContents(repoContents).join('\n\n');
    
    //console.log('📚 Repository context cached, size:', repoContextStr.length, 'characters');
    
    // Apply compression if needed
    cachedRepoContext = compressRepoContext(repoContextStr);
    
    return cachedRepoContext;
  } catch (error) {
    console.error('❌ Error getting repository context:', error);
    return '';
  }
}

// Function to get repository contents recursively using DOM scraping
async function getRepositoryContents(owner, repo, path, branch) {
  const contents = {};
  const CONCURRENT_LIMIT = 5; // Limit concurrent file fetches
  //console.log(`📂 Fetching contents for path: "${path || '/'}"`);
  
  try {
    const encodedPath = path ? `/${encodeURIComponent(path)}` : '';
    const encodedBranch = encodeURIComponent(branch);
    const url = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/${encodedBranch}${encodedPath}`;
    //console.log('🌐 Fetching URL:', url);
    
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
    const html = await response.text();
    //console.log('📄 Received HTML size:', html.length, 'characters');
    
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const items = Array.from(doc.querySelectorAll('.react-directory-row')).map(row => {
      const icon = row.querySelector('.icon-directory');
      const link = row.querySelector('.react-directory-filename-cell a');
      const fullPath = link?.getAttribute('href')?.split(`/${owner}/${repo}/`)[1]?.split('/').slice(2).join('/');
      const isDirectory = !!icon || link?.getAttribute('aria-label')?.toLowerCase().includes('directory');
      
      return {
        name: link?.textContent?.trim(),
        path: fullPath || '',
        type: isDirectory ? 'dir' : 'file'
      };
    }).filter(item => item.name && item.path);

    //console.log(`📋 Found ${items.length} items:`, items.map(i => `${i.type === 'dir' ? '📁' : '📄'} ${i.path}`));

    // Separate files and directories
    const files = items.filter(item => item.type === 'file' && !shouldSkipFile(item.path));
    const directories = items.filter(item => item.type === 'dir');

    // Process files in chunks to limit concurrent requests
    const processFileChunk = async (fileChunk) => {
      const filePromises = fileChunk.map(async (item) => {
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodedBranch}/${encodeURIComponent(item.path)}`;
        //console.log(`📄 Fetching file: ${item.path}`);
        
        try {
          const rawResponse = await fetch(rawUrl);
          if (rawResponse.ok) {
            const text = await rawResponse.text();
            //console.log(`✅ Fetched file ${item.path}, size: ${text.length} characters`);
            if (looksBinary(text)) return null; // skip binary content
            return [item.path, text];
          } else {
            console.error(`❌ Failed to fetch ${item.path}, status: ${rawResponse.status}`);
            return [item.path, `Error: Could not fetch file content`];
          }
        } catch (error) {
          console.error(`❌ Error fetching file ${item.path}:`, error);
          return [item.path, `Error: Could not fetch file content`];
        }
      });
      
      const results = await Promise.all(filePromises);
      results.filter(Boolean).forEach(([path, content]) => {
        contents[path] = content;
      });
    };

    // Process files in chunks
    for (let i = 0; i < files.length; i += CONCURRENT_LIMIT) {
      const chunk = files.slice(i, i + CONCURRENT_LIMIT);
      await processFileChunk(chunk);
    }

    // Process all directories in parallel
    if (directories.length > 0) {
      const dirPromises = directories.map(async (item) => {
        //console.log(`📁 Entering directory: ${item.path}`);
        const dirContents = await getRepositoryContents(owner, repo, item.path, branch);
        //console.log(`📁 Finished directory: ${item.path}`);
        return [item.path, dirContents];
      });

      const dirResults = await Promise.all(dirPromises);
      dirResults.forEach(([path, dirContent]) => {
        contents[path] = dirContent;
      });
    }
  } catch (error) {
    console.error(`❌ Error fetching directory ${path}:`, error);
    return `Error: Could not fetch directory contents`;
  }

  //console.log(`✅ Completed path: "${path || '/'}", found ${Object.keys(contents).length} items`);
  return contents;
}

// Track the current repo so context/history reset when navigating to another repo
let currentRepoKey = null;

// Initialize the extension
function initializeExtension() {
  // Check if we're on a repository page
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (!parts[1]) return;

  const repoKey = `${parts[0]}/${parts[1]}`.toLowerCase();
  if (repoKey !== currentRepoKey) {
    currentRepoKey = repoKey;
    cachedRepoContext = null;
    conversationHistory = [];
  }

  // Don't inject if button already exists
  if (document.querySelector('.repo-talk-button')) return;

  // Try to inject the button
  injectChatButton();
}

// Watch for navigation changes (GitHub uses Turbo + React, which replace <main>,
// so observe <body> rather than <main>)
let pendingCheck = false;
const observer = new MutationObserver(() => {
  if (pendingCheck) return;
  pendingCheck = true;
  requestAnimationFrame(() => {
    pendingCheck = false;
    if (!document.querySelector('.repo-talk-button') && findSidebarAnchor()) {
      initializeExtension();
    }
  });
});

observer.observe(document.body, {
  childList: true,
  subtree: true
});

// Initial call
initializeExtension();
