'use strict';

(function () {
  const savedTheme = localStorage.getItem('lf_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  document.getElementById('themeToggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('lf_theme', next);
  });

  function getCookie(name) {
    const match = document.cookie.match(new RegExp(`(^| )${name}=([^;]+)`));
    return match ? decodeURIComponent(match[2]) : '';
  }

  const params = new URLSearchParams(window.location.search);
  const editId = params.get('edit');
  let originalSlug = '';
  let slugTimer = null;
  let currentBaseDomain = 'go.seudominio.com';
  let currentProtocol = 'https';

  const slugInput = document.getElementById('slug');
  const slugStatus = document.getElementById('slugStatus');
  const liveUrlPreview = document.getElementById('liveUrlPreview');
  const alertErr = document.getElementById('linkFormAlert');
  const alertOk = document.getElementById('linkFormSuccess');

  function showErr(msg) {
    alertOk.classList.add('hidden');
    alertErr.textContent = msg;
    alertErr.classList.remove('hidden');
  }

  function showOk(msg) {
    alertErr.classList.add('hidden');
    alertOk.textContent = msg;
    alertOk.classList.remove('hidden');
  }

  function updatePreview(rawSlug) {
    const label = rawSlug || 'nomedolink';
    liveUrlPreview.textContent = `Seu link ficará assim: ${currentProtocol}://${label}.${currentBaseDomain}`;
  }

  async function init() {
    const meRes = await fetch('/api/auth/me');
    if (meRes.status === 401) {
      window.location.href = '/login';
      return;
    }
    const me = await meRes.json();
    currentBaseDomain = me.config.baseDomain || 'go.seudominio.com';
    currentProtocol = me.config.publicProtocol || 'https';
    document.getElementById('baseDomainAddon').textContent = `.${currentBaseDomain}`;
    updatePreview('');

    if (editId) {
      document.getElementById('formPageTitle').textContent = 'Editar Subdomínio';
      const res = await fetch(`/api/links/${editId}`);
      if (!res.ok) {
        showErr('Link não encontrado.');
        return;
      }
      const { link } = await res.json();
      originalSlug = link.slug;
      slugInput.value = link.slug;
      updatePreview(link.slug);
      document.getElementById('destinationUrl').value = link.destinationUrl;
      document.getElementById('title').value = link.title || '';
      document.getElementById('redirectType').value = String(link.redirectType || 302);
      document.getElementById('socialDescription').value = link.socialDescription || '';
      document.getElementById('socialImageUrl').value = link.socialImageUrl || '';
      if (link.expiresAt) {
        document.getElementById('expiresAt').value = new Date(link.expiresAt).toISOString().slice(0, 16);
      }
    }
  }

  // Impede digitação de pontos ou sufixo ".go.seudominio.com" e valida disponibilidade em tempo real
  slugInput.addEventListener('input', () => {
    clearTimeout(slugTimer);

    // Remove automaticamente qualquer tentativa de colar o domínio base
    let val = slugInput.value.trim().toLowerCase();
    if (val.includes('.')) {
      slugStatus.className = 'field-hint err';
      slugStatus.textContent = 'Digite apenas o nome do link (ex.: minhaloja), sem pontos nem ".go.seudominio.com".';
      updatePreview(val.split('.')[0]);
      return;
    }

    updatePreview(val);

    if (!val) {
      slugStatus.className = 'field-hint';
      slugStatus.textContent = '3 a 63 caracteres: letras minúsculas, números e hífen.';
      return;
    }

    if (editId && val === originalSlug) {
      slugStatus.className = 'field-hint ok';
      slugStatus.textContent = 'Subdomínio atual mantido.';
      return;
    }

    slugTimer = setTimeout(async () => {
      const res = await fetch(`/api/links/check-slug?slug=${encodeURIComponent(val)}`);
      const data = await res.json();
      if (data.available) {
        slugStatus.className = 'field-hint ok';
        slugStatus.textContent = `Disponível: ${currentProtocol}://${val}.${currentBaseDomain}`;
      } else {
        slugStatus.className = 'field-hint err';
        slugStatus.textContent = data.reason || 'Indisponível.';
      }
    }, 300);
  });

  document.getElementById('createLinkForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById('saveLinkBtn');
    const slug = slugInput.value.trim().toLowerCase();

    if (slug.includes('.')) {
      showErr('Digite apenas o nome do link (ex.: minhaloja), sem pontos ou domínio.');
      return;
    }

    const linkPassword = document.getElementById('linkPassword').value;

    const payload = {
      slug,
      destinationUrl: document.getElementById('destinationUrl').value.trim(),
      title: document.getElementById('title').value.trim(),
      redirectType: Number(document.getElementById('redirectType').value),
      expiresAt: document.getElementById('expiresAt').value || null,
      socialDescription: document.getElementById('socialDescription').value.trim(),
      socialImageUrl: document.getElementById('socialImageUrl').value.trim()
    };

    if (linkPassword) {
      payload.passwordProtected = true;
      payload.linkPassword = linkPassword;
    }

    if (editId && slug !== originalSlug) {
      const ok = confirm('Alterar o subdomínio quebrará links já partilhados. Deseja confirmar a alteração?');
      if (!ok) return;
      payload.confirmSlugChange = true;
    }

    saveBtn.disabled = true;
    try {
      const url = editId ? `/api/links/${editId}` : '/api/links';
      const method = editId ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCookie('lf_csrf')
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        showErr(data.error || 'Erro ao guardar o subdomínio.');
        return;
      }

      showOk(`Subdomínio guardado: ${data.link.shortUrl}`);
      setTimeout(() => {
        window.location.href = '/dashboard';
      }, 900);
    } catch {
      showErr('Erro de ligação ao servidor.');
    } finally {
      saveBtn.disabled = false;
    }
  });

  init();
})();
