'use strict';

(function () {
  let detailChart = null;
  let currentShortUrl = '';

  const savedTheme = localStorage.getItem('lf_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  document.getElementById('themeToggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('lf_theme', next);
  });

  const params = new URLSearchParams(window.location.search);
  const linkId = params.get('id');
  if (!linkId) {
    window.location.href = '/dashboard';
    return;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSimpleMetricList(containerId, items, labelKey, emptyText) {
    const el = document.getElementById(containerId);
    if (!items || !items.length) {
      el.innerHTML = `<p class="page-subtitle">${emptyText}</p>`;
      return;
    }
    const max = Math.max(1, ...items.map((i) => i.clicks));
    el.innerHTML = items
      .map((item) => {
        const pct = Math.round((item.clicks / max) * 100);
        const iconHtml = item.flagIcon
          ? `<iconify-icon icon="${escapeHtml(item.flagIcon)}" width="18"></iconify-icon>`
          : '';
        return `
          <div class="metric-item">
            <div class="metric-item-top">
              <span class="metric-label">${iconHtml}<span>${escapeHtml(item[labelKey])}</span></span>
              <strong>${item.clicks}</strong>
            </div>
            <div class="metric-bar-track"><div class="metric-bar-fill" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join('');
  }

  async function loadDetails() {
    const q = new URLSearchParams({
      period: document.getElementById('detailPeriod').value,
      device: document.getElementById('detailDevice').value,
      channel: document.getElementById('detailChannel').value
    });

    const res = await fetch(`/api/analytics/links/${encodeURIComponent(linkId)}?${q.toString()}`);
    if (res.status === 401) {
      window.location.href = '/login';
      return;
    }
    if (!res.ok) {
      const errEl = document.getElementById('detailAlert');
      errEl.textContent = 'Não foi possível carregar as métricas deste subdomínio.';
      errEl.classList.remove('hidden');
      return;
    }

    const data = await res.json();
    currentShortUrl = data.link.shortUrl;

    document.getElementById('detailTitle').textContent = data.link.title || data.link.slug;
    document.getElementById('detailSubdomain').textContent = `${data.link.shortUrl} -> ${data.link.destinationUrl}`;
    document.getElementById('safeTestBtn').href = `${data.link.shortUrl}/?lf_test=1`;

    document.getElementById('detailHumanClicks').textContent = data.summary.humanClicks.toLocaleString('pt-PT');
    document.getElementById('detailUniqueVisitors').textContent = data.summary.uniqueVisitors.toLocaleString('pt-PT');
    document.getElementById('detailBotClicks').textContent = data.summary.botClicks.toLocaleString('pt-PT');
    document.getElementById('detailBotRate').textContent = `${data.summary.botRate}%`;

    const ctx = document.getElementById('detailChart').getContext('2d');
    if (detailChart) detailChart.destroy();
    detailChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.byDay.map((d) => d.date),
        datasets: [
          {
            label: 'Cliques Humanos',
            data: data.byDay.map((d) => d.clicks),
            backgroundColor: '#38bdf8',
            borderRadius: 8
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

    renderSimpleMetricList('detailCountries', data.countries, 'name', 'Sem dados de países.');
    renderSimpleMetricList('detailChannels', data.channels, 'name', 'Sem dados de canais.');
    renderSimpleMetricList('detailReferrers', data.referrers, 'domain', 'Sem referrers.');
    renderSimpleMetricList('detailDevices', data.devices, 'name', 'Sem dados de dispositivos.');
    renderSimpleMetricList('detailBrowsers', data.browsers, 'name', 'Sem dados de navegadores.');
    renderSimpleMetricList('detailCities', data.cities, 'city', 'Sem dados de cidades.');
    renderSimpleMetricList('detailOs', data.os, 'name', 'Sem dados de sistemas.');

    const tbody = document.getElementById('recentClicksBody');
    if (!data.recentClicks.length) {
      tbody.innerHTML = '<tr><td colspan="6">Sem eventos recentes neste período.</td></tr>';
      return;
    }

    tbody.innerHTML = data.recentClicks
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
            <td>
              <span class="metric-label">
                <iconify-icon icon="${escapeHtml(ev.flagIcon)}" width="18"></iconify-icon>
                <span>${escapeHtml(loc)}</span>
              </span>
            </td>
            <td>
              <span class="ip-badge">
                <iconify-icon icon="solar:server-minimalistic-bold" width="14"></iconify-icon>
                <span>${escapeHtml(ev.publicIp || 'Indisponível')}</span>
              </span>
            </td>
            <td class="origin-url-cell">
              <div style="font-weight:700;text-transform:capitalize;">${escapeHtml(ev.channel)}</div>
              <div>${originHtml}</div>
            </td>
            <td>${escapeHtml(ev.deviceType)} / ${escapeHtml(ev.browser)} (${escapeHtml(ev.os)})</td>
            <td>${typeBadge}</td>
          </tr>`;
      })
      .join('');
  }

  document.getElementById('applyDetailFilters').addEventListener('click', loadDetails);
  document.getElementById('copyDetailUrlBtn').addEventListener('click', () => {
    if (currentShortUrl) navigator.clipboard.writeText(currentShortUrl);
  });
  document.getElementById('exportLinkCsvBtn').addEventListener('click', () => {
    const period = document.getElementById('detailPeriod').value;
    window.location.href = `/api/analytics/export?linkId=${encodeURIComponent(linkId)}&period=${encodeURIComponent(period)}`;
  });

  loadDetails();
})();
