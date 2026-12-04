// Bot 視点ビュー（レーダー）
// - Botの向き（yaw）を矢印で表示し、周囲エンティティを上から見たレーダーにプロット
// - サーバー側で算出した「注視対象」(gazeTarget) をハイライト
// - 実映像は取得不可（ヘッドレスbot）のため、視線方向・対象・座標の可視化で代替
(function () {
  'use strict';

  const ENABLED_KEY = 'craftmate.botview.enabled';
  const RANGE_BLOCKS = 48;   // レーダー表示範囲（ブロック）
  const CANVAS_SIZE = 168;   // CSS px

  const panel = document.getElementById('botview-panel');
  const canvas = document.getElementById('botview-canvas');
  const toggle = document.getElementById('botview-toggle');
  const gazeText = document.getElementById('botview-gaze');
  const offlineOverlay = document.getElementById('botview-offline');
  if (!panel || !canvas) return;

  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = CANVAS_SIZE * dpr;
  canvas.height = CANVAS_SIZE * dpr;
  ctx.scale(dpr, dpr);

  const t = (key, values) => (window.craftMateI18n ? window.craftMateI18n.t(key, values) : key);

  let enabled = true;
  try { enabled = localStorage.getItem(ENABLED_KEY) !== 'false'; } catch { }
  if (toggle) toggle.checked = enabled;

  let lastStatus = null; // { connected, status }

  const CATEGORY_COLORS = {
    hostile: '#ff5f56',
    player: '#4da3ff',
    animal: '#5dd87f',
    item: '#ffd166',
    other: '#9aa0a6',
  };

  function setEnabled(value) {
    enabled = !!value;
    if (toggle) toggle.checked = enabled;
    try { localStorage.setItem(ENABLED_KEY, enabled ? 'true' : 'false'); } catch { }
    panel.classList.toggle('botview-disabled', !enabled);
    if (enabled) draw();
  }

  function draw() {
    const w = CANVAS_SIZE;
    const cx = w / 2;
    const cy = w / 2;
    const scale = (w / 2 - 8) / RANGE_BLOCKS;

    ctx.clearRect(0, 0, w, w);

    // 背景・グリッド
    ctx.fillStyle = '#141419';
    ctx.beginPath();
    ctx.arc(cx, cy, w / 2 - 1, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (const r of [0.25, 0.5, 0.75, 1]) {
      ctx.beginPath();
      ctx.arc(cx, cy, (w / 2 - 8) * r, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 北(+Z)方向マーカー: 上 = -Z? ここでは +Z を下にマップ（Minecraftのyaw=0が+Z）
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('S', cx, w - 4);

    const st = lastStatus && lastStatus.status;
    if (!lastStatus || lastStatus.connected === false || !st || !st.position) {
      drawOffline();
      return;
    }

    const bot = st.position;
    const view = st.view;

    // エンティティをプロット（botからの相対座標、上=北=-Z ではなく x右/z下 の簡易マップ）
    const entities = Array.isArray(st.nearbyEntities) ? st.nearbyEntities : [];
    for (const e of entities) {
      if (!e.position) continue;
      const dx = (e.position.x - bot.x) * scale;
      const dz = (e.position.z - bot.z) * scale;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > w / 2 - 10) continue;
      const isGaze = view && view.gazeTarget &&
        (e.displayName === view.gazeTarget.name || e.name === view.gazeTarget.name) &&
        Math.abs(e.distance - view.gazeTarget.distance) < 2;
      ctx.fillStyle = isGaze ? '#ffdd55' : (CATEGORY_COLORS[e.category] || CATEGORY_COLORS.other);
      ctx.beginPath();
      ctx.arc(cx + dx, cy + dz, isGaze ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      if (isGaze) {
        ctx.strokeStyle = '#ffdd55';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(cx + dx, cy + dz, 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Bot本体 + 視線矢印（yaw=0 → +Z = canvas下方向）
    const yaw = view ? view.yaw : 0;
    // 画面座標での前方ベクトル: x=-sin(yaw), z=cos(yaw)
    const fx = -Math.sin(yaw);
    const fy = Math.cos(yaw);
    const angle = Math.atan2(fy, fx);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    // 矢印（三角形）
    ctx.fillStyle = '#7ee0a3';
    ctx.beginPath();
    ctx.moveTo(9, 0);
    ctx.lineTo(-5, -5);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Bot中心点
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    // 注視テキスト
    if (gazeText) {
      if (view && view.gazeTarget) {
        const g = view.gazeTarget;
        gazeText.textContent = t('botViewGazeTarget', { name: g.name, distance: Math.round(g.distance * 10) / 10 });
        gazeText.classList.remove('botview-gaze-none');
      } else {
        gazeText.textContent = t('botViewGazeNone');
        gazeText.classList.add('botview-gaze-none');
      }
    }

    if (offlineOverlay) offlineOverlay.hidden = true;
  }

  function drawOffline() {
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    ctx.fillStyle = '#141419';
    ctx.beginPath();
    ctx.arc(CANVAS_SIZE / 2, CANVAS_SIZE / 2, CANVAS_SIZE / 2 - 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(t('botViewOffline'), CANVAS_SIZE / 2, CANVAS_SIZE / 2);
    if (offlineOverlay) offlineOverlay.hidden = false;
    if (gazeText) {
      gazeText.textContent = t('botViewOffline');
      gazeText.classList.add('botview-gaze-none');
    }
  }

  // status イベントを購読（app.js と独立に受信）
  try {
    socket.on('status', (payload) => {
      if (!payload) return;
      lastStatus = payload;
      if (enabled) draw();
    });
    socket.on('disconnect', () => {
      lastStatus = { connected: false, status: null };
      if (enabled) drawOffline();
    });
    socket.on('connect', () => {
      // 再接続後は次のstatus tickで再描画される
    });
  } catch (e) {
    console.warn('[BotView] socket binding failed:', e);
    drawOffline();
  }

  if (toggle) {
    // summary(details開閉)内にあるため、クリックがdetailsをトグルしないよう伝播を止める
    toggle.addEventListener('click', (e) => e.stopPropagation());
    toggle.addEventListener('change', () => setEnabled(toggle.checked));
  }

  panel.classList.toggle('botview-disabled', !enabled);
  drawOffline();
})();
