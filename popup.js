document.addEventListener('DOMContentLoaded', function() {
  const modelSelect = document.getElementById('model');
  const modelSearch = document.getElementById('modelSearch');
  const modelError = document.getElementById('modelError');
  let allModels = []; // Store all models for filtering

  // Default model for new users (free, 1M-token context)
  const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl:free';
  const DEFAULT_MODEL_NAME = 'NVIDIA: Nemotron 3.5 Super VL (free)';
  let currentModel = DEFAULT_MODEL;

  // Show the current model in the search box and select it in the list
  function showCurrentModel() {
    const data = allModels.find(m => m.id === currentModel);
    modelSearch.value = data?.name || (currentModel === DEFAULT_MODEL ? DEFAULT_MODEL_NAME : currentModel);
    if (allModels.length) {
      updateModelList('');
      modelSelect.value = currentModel;
      modelSelect.style.display = 'none';
    }
  }

  // Function to format price to millions
  function formatPriceToMillions(priceStr) {
    if (!priceStr || priceStr === 'N/A') return 'N/A';
    // Remove '$' if present and convert to number
    const price = parseFloat(priceStr.replace('$', ''));
    if (isNaN(price)) return priceStr;
    // Convert to price per 1M tokens (multiply by 1,000,000)
    return `$${(price * 1000000).toFixed(2)}`;
  }

  // Function to update the model list based on search
  function updateModelList(searchTerm = '') {
    const searchLower = searchTerm.toLowerCase();
    const filteredModels = allModels.filter(model => 
      model.name.toLowerCase().includes(searchLower) ||
      model.id.toLowerCase().includes(searchLower)
    );

    modelSelect.innerHTML = '';
    filteredModels.forEach(model => {
      const option = document.createElement('option');
      option.value = model.id;
      option.dataset.name = model.name; // Store model name for reference
      
      // Format prices for 1M tokens
      let priceText = '';
      if (model.pricing?.prompt && model.pricing?.completion) {
        const promptPrice = formatPriceToMillions(model.pricing.prompt);
        const completionPrice = formatPriceToMillions(model.pricing.completion);
        priceText = `(${promptPrice}/${completionPrice} per 1M tokens)`;
      } else {
        priceText = '(pricing N/A)';
      }
      
      option.textContent = `${model.name} ${priceText}`;
      modelSelect.appendChild(option);
    });

    if (filteredModels.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No models found';
      modelSelect.appendChild(option);
    }

    // Show select when there are models to display
    modelSelect.style.display = filteredModels.length > 0 ? 'block' : 'none';
  }

  // Function to fetch available models
  async function fetchModels(apiKey) {
    if (!apiKey) {
      modelSelect.innerHTML = '<option value="">Please enter API key first</option>';
      return;
    }

    try {
      // console.log('Fetching models with API key:', apiKey.substring(0, 4) + '...');
      
      const modelsResponse = await fetch('https://openrouter.ai/api/v1/models', {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://github.com',
          'Content-Type': 'application/json'
        }
      });
      
      if (modelsResponse.ok) {
        const modelsData = await modelsResponse.json();
        // console.log('Models API response:', modelsData);
        
        if (modelsData.data && Array.isArray(modelsData.data)) {
          allModels = modelsData.data
            .filter(model => model.context_length > 0)
            .map(model => ({
              id: model.id,
              name: model.name || model.id,
              created: model.created,
              pricing: {
                prompt: model.pricing?.prompt || 'N/A',
                completion: model.pricing?.completion || 'N/A'
              },
              contextSize: model.context_length
            }))
            // Sort by creation date, newest first
            .sort((a, b) => b.created - a.created);
        }
      } else {
        // console.log('Falling back to default models list');
        allModels = [
          { 
            id: 'nvidia/nemotron-3.5-super-vl:free', 
            name: 'NVIDIA: Nemotron 3.5 Super VL (free)', 
            created: Date.now(), 
            pricing: { prompt: '0', completion: '0' },
            contextSize: 1000000
          },
          { 
            id: 'anthropic/claude-3-opus', 
            name: 'Claude 3 Opus', 
            created: Date.now() - 1, 
            pricing: { prompt: '$0.0015', completion: '$0.0015' },
            contextSize: 200000
          },
          { 
            id: 'anthropic/claude-3-sonnet', 
            name: 'Claude 3 Sonnet', 
            created: Date.now() - 2, 
            pricing: { prompt: '$0.0003', completion: '$0.0003' },
            contextSize: 200000
          },
          { 
            id: 'meta-llama/llama-2-70b-chat', 
            name: 'Llama 2 70B', 
            created: Date.now() - 4, 
            pricing: { prompt: '$0.0004', completion: '$0.0012' },
            contextSize: 4096
          }
        ];
      }

      modelError.style.display = 'none';
    } catch (error) {
      console.error('Error details:', error);
      modelError.textContent = `Failed to load models: ${error.message}`;
      modelError.style.display = 'block';
      modelSelect.innerHTML = '<option value="">Failed to load models</option>';
    }
  }

  // Load saved settings
  chrome.storage.sync.get(['apiKey', 'model'], function(result) {
    currentModel = result.model || DEFAULT_MODEL;
    showCurrentModel();

    if (result.apiKey) {
      document.getElementById('apiKey').value = result.apiKey;
      fetchModels(result.apiKey).then(showCurrentModel);
    } else {
      modelSelect.innerHTML = '<option value="">Please enter API key first</option>';
    }
  });

  // Add search input event listeners
  modelSearch.addEventListener('focus', () => {
    updateModelList(modelSearch.value);
    modelSelect.style.display = 'block';
  });

  modelSearch.addEventListener('input', (e) => {
    updateModelList(e.target.value);
  });

  // Hide model list when clicking outside
  document.addEventListener('click', (e) => {
    if (!modelSearch.contains(e.target) && !modelSelect.contains(e.target)) {
      modelSelect.style.display = 'none';
    }
  });

  // When model is selected
  modelSelect.addEventListener('change', async function() {
    const selectedModel = this.value;
    if (selectedModel) currentModel = selectedModel;
    const selectedModelData = allModels.find(m => m.id === selectedModel);
    
    // Save selected model
    chrome.storage.sync.set({ model: selectedModel });
    
    // Update model context size in content script
    const tabs = await chrome.tabs.query({active: true, currentWindow: true});
    if (tabs[0]) {
      chrome.tabs.sendMessage(tabs[0].id, {
        action: 'updateModelContextSize',
        contextSize: selectedModelData?.contextSize || 1000000 // default to 1000000 if not specified
      });
    }
    
    // Update search input with selected model name
    const selectedOption = modelSelect.querySelector(`option[value="${selectedModel}"]`);
    if (selectedOption) {
      modelSearch.value = selectedOption.dataset.name;
    }
    modelSelect.style.display = 'none';
  });

  // Add input event listener for API key to refresh models when changed
  document.getElementById('apiKey').addEventListener('input', function(e) {
    const apiKey = e.target.value.trim();
    if (apiKey) {
      fetchModels(apiKey).then(showCurrentModel);
    } else {
      modelSelect.innerHTML = '<option value="">Please enter API key first</option>';
      modelSelect.style.display = 'none';
    }
  });

  // Save settings
  document.getElementById('save').addEventListener('click', function() {
    const apiKey = document.getElementById('apiKey').value;
    const model = modelSelect.value || currentModel;
    
    chrome.storage.sync.set({
      apiKey: apiKey,
      model: model
    }, function() {
      // Visual feedback
      const button = document.getElementById('save');
      button.textContent = 'Saved!';
      setTimeout(() => {
        button.textContent = 'Save Settings';
      }, 2000);
    });
  });

  // Get API Key button
  document.getElementById('getApiKey').addEventListener('click', function() {
    chrome.tabs.create({ url: 'https://openrouter.ai/settings/keys' });
  });

  // Support button
  document.getElementById('support').addEventListener('click', function() {
    chrome.tabs.create({ url: 'https://buy.stripe.com/14k15Z1pU2X23ra3ce' });
  });
});
