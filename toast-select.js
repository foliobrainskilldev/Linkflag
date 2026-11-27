'use strict';

(function () {
  let backdrop = null;
  let sheet = null;
  let sheetTitle = null;
  let sheetList = null;

  function ensureToastDom() {
    if (sheet) return;

    backdrop = document.createElement('div');
    backdrop.className = 'lf-toast-backdrop';
    backdrop.addEventListener('click', closeToast);

    sheet = document.createElement('div');
    sheet.className = 'lf-toast-sheet';
    sheet.innerHTML = `
      <div class="lf-toast-header">
        <span class="lf-toast-title">Selecionar</span>
        <button type="button" class="lf-toast-close" aria-label="Fechar">&times;</button>
      </div>
      <div class="lf-toast-list"></div>
    `;

    sheetTitle = sheet.querySelector('.lf-toast-title');
    sheetList = sheet.querySelector('.lf-toast-list');
    sheet.querySelector('.lf-toast-close').addEventListener('click', closeToast);

    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeToast();
    });
  }

  function closeToast() {
    if (!sheet) return;
    backdrop.classList.remove('open');
    sheet.classList.remove('open');
  }

  function openToast(selectEl, triggerBtn) {
    ensureToastDom();
    sheetTitle.textContent = selectEl.getAttribute('aria-label') || selectEl.dataset.label || 'Selecionar opção';
    sheetList.innerHTML = '';

    Array.from(selectEl.options).forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lf-toast-option' + (opt.selected ? ' selected' : '');

      const labelSpan = document.createElement('span');
      labelSpan.textContent = opt.textContent;
      btn.appendChild(labelSpan);

      if (opt.selected) {
        const checkSpan = document.createElement('span');
        checkSpan.textContent = '✓';
        btn.appendChild(checkSpan);
      }

      btn.addEventListener('click', () => {
        selectEl.value = opt.value;
        triggerBtn.querySelector('.lf-select-label').textContent = opt.textContent;
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        closeToast();
      });

      sheetList.appendChild(btn);
    });

    requestAnimationFrame(() => {
      backdrop.classList.add('open');
      sheet.classList.add('open');
    });
  }

  function syncTriggerLabel(selectEl, triggerBtn) {
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    triggerBtn.querySelector('.lf-select-label').textContent = selectedOpt ? selectedOpt.textContent : 'Selecionar';
  }

  function upgradeSelect(selectEl) {
    if (selectEl.dataset.lfUpgraded === 'true') return;
    selectEl.dataset.lfUpgraded = 'true';
    selectEl.classList.add('lf-native-hidden');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'lf-select-trigger';
    trigger.innerHTML = `
      <span class="lf-select-label"></span>
      <svg class="lf-chevron" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
      </svg>
    `;

    syncTriggerLabel(selectEl, trigger);
    trigger.addEventListener('click', () => openToast(selectEl, trigger));
    selectEl.addEventListener('change', () => syncTriggerLabel(selectEl, trigger));

    // Mantém sincronizado se algum script alterar select.value diretamente (ex: edição de link)
    const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (valueDesc && valueDesc.set) {
      Object.defineProperty(selectEl, 'value', {
        get() {
          return valueDesc.get.call(this);
        },
        set(val) {
          valueDesc.set.call(this, val);
          syncTriggerLabel(this, trigger);
        }
      });
    }

    selectEl.parentNode.insertBefore(trigger, selectEl.nextSibling);
  }

  function initAll() {
    document.querySelectorAll('select').forEach(upgradeSelect);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll);
  } else {
    initAll();
  }

  const observer = new MutationObserver(initAll);
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
