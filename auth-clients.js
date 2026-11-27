'use strict';

(function () {
  const savedTheme = localStorage.getItem('lf_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);

  const themeToggle = document.getElementById('themeToggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('lf_theme', next);
    });
  }

  const alertBox = document.getElementById('authAlert');
  const submitBtn = document.getElementById('submitBtn');
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');

  function showError(msg) {
    if (!alertBox) return;
    alertBox.textContent = msg;
    alertBox.classList.remove('hidden');
  }

  function clearError() {
    if (!alertBox) return;
    alertBox.textContent = '';
    alertBox.classList.add('hidden');
  }

  if (registerForm) {
    const userInput = document.getElementById('username');
    const passInput = document.getElementById('password');
    const userHint = document.getElementById('usernameHint');
    const passHint = document.getElementById('passwordHint');

    userInput.addEventListener('input', () => {
      const val = userInput.value.trim();
      const ok =
        /^[a-z0-9-]+$/.test(val) &&
        val.length >= 3 &&
        val.length <= 30 &&
        !val.startsWith('-') &&
        !val.endsWith('-') &&
        !val.includes('--');
      userHint.className = `field-hint ${val ? (ok ? 'ok' : 'err') : ''}`;
      userHint.textContent = ok
        ? 'Nome de utilizador válido.'
        : '3 a 30 caracteres: apenas letras minúsculas, números e hífen (sem espaços).';
    });

    passInput.addEventListener('input', () => {
      const ok = passInput.value.length >= 8;
      passHint.className = `field-hint ${passInput.value ? (ok ? 'ok' : 'err') : ''}`;
      passHint.textContent = ok ? 'Tamanho de senha válido.' : 'A senha deve ter pelo menos 8 caracteres.';
    });

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();

      const username = userInput.value.trim();
      const password = passInput.value;

      submitBtn.disabled = true;
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) {
          showError(data.error || 'Não foi possível criar a conta.');
          return;
        }
        window.location.replace('/dashboard');
      } catch {
        showError('Erro de ligação ao servidor. Tente novamente.');
      } finally {
        submitBtn.disabled = false;
      }
    });
  }

  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearError();

      const username = document.getElementById('username').value.trim();
      const password = document.getElementById('password').value;

      submitBtn.disabled = true;
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (!res.ok) {
          showError(data.error || 'Credenciais inválidas.');
          return;
        }
        window.location.replace('/dashboard');
      } catch {
        showError('Erro de ligação ao servidor. Tente novamente.');
      } finally {
        submitBtn.disabled = false;
      }
    });
  }
})();
