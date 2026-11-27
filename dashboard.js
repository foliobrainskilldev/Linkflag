'use strict';

(function () {
  let clicksChartInstance = null;

  // Tema claro/escuro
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

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showAlert(msg) {
    const el = document.getElementById('dashboardAlert');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function buildFilterQuery() {
    const params = new URLSearchParams();
    params.set('period', document.getElementById('filterPeriod').value);
    const from = document.getElementById('filterFrom').value;
    const to = document.getElementById('filterTo').value;
    const device = document.getElementById('filterDevice').value;
    const channel = document.getElementById('filterChannel').value;
    const country = document.getElementById('filterCountry').value.trim().toUpperCase();
    const referrer = document.getElementById('filterReferrer').value.trim();

    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (device) params.set('device', device);
    if (channel) params.set('channel', channel);
    if (country) params.set('country', country);
    if (referrer) params.set('referrer', referrer);
    return params.toString();
  }

  async function loadSession() {
    const res = await fetch('/api/auth/me');
    if (res.status === 401) {
      window.location.href = '/login';
      return;
    }
    const data = await res.json();
    document.getElementById('navUsername').textContent = data.user.username;
    if (data.config && data.config.retentionDays) {
      document.getElementById('retentionNotice').textContent =
        `Retenção de eventos brutos: ${data.config.retentionDays} dias.`;
    }
  }

  async function loadOverview() {
    try {
      const res = await fetch(`/api/analytics/overview?${buildFilterQuery()}`);
      if (!res.ok) throw new Error('Falha ao carregar métricas.');
      const data = await res.json();

      const k = data.kpis;
      document.getElementById('kpiHumanClicks').textContent = k.humanClicksPeriod.toLocaleString('pt-PT');
      const trendEl = document.getElementById('kpiHumanTrend');
      const sign = k.humanClicksTrend > 0 ? '+' : '';
      trendEl.textContent = `${sign}${k.humanClicksTrend}% vs período anterior`;
      trendEl.className = `kpi-meta ${k.humanClicksTrend > 0 ? 'trend-up' : k.humanClicksTrend < 0 ? 'trend-down' : 'trend-flat'}`;

      document.getElementById('kpiUniqueVisitors').textContent = k.uniqueVisitors.toLocaleString('pt-PT');
      document.getElementById('kpiQuickWindows').textContent = `Hoje: ${k.today} | 7d: ${k.last7d} | 30d: ${k.last30d}`;
      document.getElementById('kpiBotsBlocked').textContent = k.botClicksBlocked.toLocaleString('pt-PT');
      document.getElementById('kpiActiveLinks').textContent = k.activeLinks.toLocaleString('pt-PT');
      document.getElementById('kpiTopLink').textContent = k.topLink
        ? `Melhor: ${k.topLink.slug} (${k.topLink.clicks} cliques)`
        : 'Melhor desempenho: --';

      renderChart(data.byDay || []);
      renderCountries(data.countries || []);
      renderRecentClicks(data.recentClicks || []);
    } catch (err) {
      showAlert(err.message);
    }
  }

  function renderChart(byDay) {
    const ctx = document.getElementById('clicksChart').getContext('2d');
    if (clicksChartInstance) clicksChartInstance.destroy();

    clicksChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: byDay.map((d) => d.date),
        datasets: [
          {
            label: 'Cliques Humanos',
            data: byDay.map((d) => d.clicks),
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.16)',
            fill: true,
            tension: 0.35
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
      }
    });
  }

  function renderCountries(countries) {
    const container = document.getElementById('countriesList');
    if (!countries.length) {
      container.innerHTML = '<p class="page-subtitle">Sem cliques humanos registados neste período.</p>';
      return;
    }

    container.innerHTML = countries
      .map((c) => {
        const trendClass = c.trend > 0 ? 'trend-up' : c.trend < 0 ? 'trend-down' : 'trend-flat';
        const trendPrefix = c.trend > 0 ? '+' : '';
        return `
          <div class="metric-item">
            <div class="metric-item-top">
              <span class="metric-label">
                <iconify-icon icon="${escapeHtml(c.flagIcon)}" width="20"></iconify-icon>
                <span>${escapeHtml(c.name)}</span>
              </span>
              <span>
                <strong>${c.clicks}</strong> (${c.percentage}%)
                <span class="${trendClass}" style="margin-left:6px;">${trendPrefix}${c.trend}%</span>
              </span>
            </div>
            <div class="metric-bar-track">
              <div class="metric-bar-fill" style="width:${Math.min(100, c.percentage)}%"></div>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderRecentClicks(recentClicks) {
    const tbody = document.getElementById('dashboardRecentClicksBody');
    if (!tbody) return;
    if (!recentClicks.length) {
      tbody.innerHTML = '<tr><td colspan="7">Sem eventos recentes neste período.</td></tr>';
      return;
    }

    tbody.innerHTML = recentClicks
      .map((ev) => {
        const dt = new Date(ev.occurredAt).toLocaleString('pt-PT');
        const loc = ev.city ? `${ev.countryName} (${ev.city})` : ev.countryName;
        const typeBadge = ev.isBot
          ? `<span class="badge badge-paused">Bot (${escapeHtml(ev.botCategory || 'unknown')})</span>`
          : '<span class="badge badge-active">Humano</span>';

        const originHtml = ev.referrer
          ? `<a href="${escapeHtml(ev.referrer)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ev.referrer)}</a>`
          : `<span>${escapeHtml(ev.originUrl || 'Acesso direto')}</span>`;

        return `
          <tr>
            <td style="white-space:nowrap;">${escapeHtml(dt)}</td>
            <td><strong>${escapeHtml(ev.slug || '--')}</strong></td>
            <td>
              <span class="metric-label">
                <iconify-icon icon="${escapeHtml(ev.flagIcon || 'solar:global-bold')}" width="18"></iconify-icon>
                <span>${escapeHtml(loc || 'Desconhecido')}</span>
              </span>
            </td>
            <td>
              <span class="ip-badge">
                <iconify-icon icon="solar:server-minimalistic-bold" width="14"></iconify-icon>
                <span>${escapeHtml(ev.publicIp || 'Indisponível')}</span>
              </span>
            </td>
            <td class="origin-url-cell">
              <div style="font-weight:700;text-transform:capitalize;">${escapeHtml(ev.channel || 'direct')}</div>
              <div>${originHtml}</div>
            </td>
            <td>${escapeHtml(ev.deviceType)} / ${escapeHtml(ev.browser)} (${escapeHtml(ev.os)})</td>
            <td>${typeBadge}</td>
          </tr>`;
      })
      .join('');
  }

  async function loadLinks() {
    const q = document.getElementById('searchLinksInput').value.trim();
    const status = document.getElementById('statusLinksSelect').value;
    const params = new URLSearchParams({ q, status, limit: '30' });

    const res = await fetch(`/api/links?${params.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    const tbody = document.getElementById('linksTableBody');

    if (!data.items.length) {
      tbody.innerHTML = '<tr><td colspan="6">Nenhum subdomínio encontrado. Crie o primeiro em "Novo Link".</td></tr>';
      return;
    }

    tbody.innerHTML = data.items
      .map((link) => {
        const badgeClass =
          link.status === 'active' ? 'badge-active' : link.status === 'paused' ? 'badge-paused' : 'badge-expired';
        const statusLabel =
          link.status === 'active' ? 'Ativo' : link.status === 'paused' ? 'Pausado' : 'Expirado';

        return `
          <tr>
            <td>
              <strong>${escapeHtml(link.fullSubdomain)}</strong>
              ${link.title ? `<div class="page-subtitle">${escapeHtml(link.title)}</div>` : ''}
            </td>
            <td style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              ${escapeHtml(link.destinationUrl)}
            </td>
            <td><span class="badge ${badgeClass}">${statusLabel}</span></td>
            <td><strong>${link.humanClicks}</strong></td>
            <td>${link.botClicks}</td>
            <td>
              <div class="actions-cell">
                <button type="button" class="btn btn-secondary btn-sm" data-copy="${escapeHtml(link.shortUrl)}" title="Copiar link">
                  <iconify-icon icon="solar:copy-bold-duotone" width="15"></iconify-icon>
                </button>
                <a href="/link-details?id=${link._id}" class="btn btn-secondary btn-sm" title="Ver métricas">
                  <iconify-icon icon="solar:chart-2-bold-duotone" width="15"></iconify-icon>
                </a>
                <a href="${escapeHtml(link.shortUrl)}/?lf_test=1" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" title="Testar sem contar clique">
                  <iconify-icon icon="solar:shield-star-bold-duotone" width="15"></iconify-icon>
                </a>
                <button type="button" class="btn btn-secondary btn-sm" data-qr="${link._id}" data-url="${escapeHtml(link.shortUrl)}" title="QR Code">
                  <iconify-icon icon="solar:qr-code-bold-duotone" width="15"></iconify-icon>
                </button>
                <a href="/create-link?edit=${link._id}" class="btn btn-secondary btn-sm" title="Editar">
                  <iconify-icon icon="solar:pen-bold-duotone" width="15"></iconify-icon>
                </a>
                <button type="button" class="btn btn-secondary btn-sm" data-toggle="${link._id}" data-active="${link.isActive}" title="${link.isActive ? 'Pausar' : 'Ativar'}">
                  <iconify-icon icon="${link.isActive ? 'solar:pause-bold-duotone' : 'solar:play-bold-duotone'}" width="15"></iconify-icon>
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-duplicate="${link._id}" title="Duplicar">
                  <iconify-icon icon="solar:documents-bold-duotone" width="15"></iconify-icon>
                </button>
                <button type="button" class="btn btn-danger btn-sm" data-delete="${link._id}" title="Excluir">
                  <iconify-icon icon="solar:trash-bin-trash-bold-duotone" width="15"></iconify-icon>
                </button>
              </div>
            </td>
          </tr>`;
      })
      .join('');
  }

  document.getElementById('linksTableBody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const csrf = getCookie('lf_csrf');

    if (btn.dataset.copy) {
      await navigator.clipboard.writeText(btn.dataset.copy);
      btn.title = 'Copiado!';
      return;
    }

    if (btn.dataset.qr) {
      const res = await fetch(`/api/links/${btn.dataset.qr}/qrcode`);
      const svg = await res.text();
      document.getElementById('qrModalUrl').textContent = btn.dataset.url;
      document.getElementById('qrContainer').innerHTML = svg;
      document.getElementById('qrModal').classList.remove('hidden');
      return;
    }

    if (btn.dataset.toggle) {
      const nextActive = btn.dataset.active !== 'true';
      await fetch(`/api/links/${btn.dataset.toggle}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ isActive: nextActive })
      });
      loadLinks();
      loadOverview();
      return;
    }

    if (btn.dataset.duplicate) {
      await fetch(`/api/links/${btn.dataset.duplicate}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({})
      });
      loadLinks();
      return;
    }

    if (btn.dataset.delete) {
      if (!confirm('Tem a certeza que deseja excluir este subdomínio?')) return;
      await fetch(`/api/links/${btn.dataset.delete}`, {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': csrf }
      });
      loadLinks();
      loadOverview();
    }
  });

  document.getElementById('filterPeriod').addEventListener('change', (e) => {
    const isCustom = e.target.value === 'custom';
    document.getElementById('filterFrom').classList.toggle('hidden', !isCustom);
    document.getElementById('filterTo').classList.toggle('hidden', !isCustom);
  });

  document.getElementById('applyFiltersBtn').addEventListener('click', loadOverview);
  document.getElementById('searchLinksInput').addEventListener('input', loadLinks);
  document.getElementById('statusLinksSelect').addEventListener('change', loadLinks);

  document.getElementById('exportCsvBtn').addEventListener('click', () => {
    window.location.href = `/api/analytics/export?${buildFilterQuery()}`;
  });

  document.getElementById('closeQrModal').addEventListener('click', () => {
    document.getElementById('qrModal').classList.add('hidden');
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': getCookie('lf_csrf') }
    });
    window.location.href = '/login';
  });

  loadSession().then(() => {
    loadOverview();
    loadLinks();
  });
})();
