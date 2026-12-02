/**
 * TASER 7 VR CID Display, Gaze Reticle & Curved Menu Geometry Helpers
 * Extracted from js/vr.js to keep rendering utilities modular and reusable.
 */

import * as THREE from 'three';

export function drawCrossedBox(ctx, x, y, w, h, loaded, label, isActive, inverted = false) {
  ctx.save();
  if (inverted) {
    ctx.fillStyle = loaded ? (isActive ? '#050505' : 'rgba(5,5,5,0.14)') : 'rgba(5,5,5,0.08)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#050505';
    ctx.lineWidth = isActive ? 7 : 4;
    ctx.strokeRect(x, y, w, h);
    if (loaded) {
      ctx.fillStyle = isActive ? '#FCBE00' : '#050505';
      ctx.font = 'bold 34px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + w / 2, y + h / 2);
    } else {
      ctx.beginPath();
      ctx.moveTo(x + 12, y + 12); ctx.lineTo(x + w - 12, y + h - 12);
      ctx.moveTo(x + w - 12, y + 12); ctx.lineTo(x + 12, y + h - 12);
      ctx.stroke();
    }
    if (isActive) {
      ctx.fillStyle = '#050505';
      ctx.fillRect(x, y + h + 10, w, 10);
    }
    ctx.restore();
    return;
  }

  if (loaded) {
    ctx.fillStyle = isActive ? '#227a2a' : '#1b5e20';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = isActive ? '#45e685' : '#2ecc71';
    ctx.fillRect(x + 6, y + 6, w - 12, h - 12);
    ctx.strokeStyle = isActive ? '#ffff00' : '#a3f7bf';
    ctx.lineWidth = isActive ? 7 : 4;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = '#041b0c';
    ctx.font = 'bold 34px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w / 2, y + h / 2);
  } else {
    ctx.fillStyle = '#2c3138';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = isActive ? '#ffff00' : '#7f8c8d';
    ctx.lineWidth = isActive ? 6 : 4;
    ctx.strokeRect(x, y, w, h);
    ctx.strokeStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.moveTo(x + 12, y + 12); ctx.lineTo(x + w - 12, y + h - 12);
    ctx.moveTo(x + w - 12, y + 12); ctx.lineTo(x + 12, y + h - 12);
    ctx.stroke();
  }
  if (isActive) {
    ctx.fillStyle = '#ffff00';
    ctx.fillRect(x, y + h + 10, w, 10);
  }
  ctx.restore();
}

export function renderCIDCanvas(ctx, width, height, state) {
  const {
    c1Loaded = false,
    c2Loaded = false,
    batteryPct = 99,
    isSafe = true,
    activeCh = 1,
    isFunkMode = false,
    cycleCount = 0
  } = state || {};

  const pct = Math.max(0, Math.min(100, Math.round(batteryPct)));
  const cycleSec = Math.max(0, Math.min(5, Math.round(Number(cycleCount) || 0)));
  const W = width;
  const H = height;

  if (pct <= 0) {
    ctx.fillStyle = '#040507';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, W - 16, H - 16);
    ctx.fillStyle = '#e74c3c';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('BATTERI 0% / UR', W / 2, H / 2);
    return;
  }

  const battX = 338, battY = 28, battW = 68, battH = 30;

  if (isSafe) {
    ctx.fillStyle = '#070b11';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, W - 16, H - 16);

    ctx.fillStyle = '#14532d';
    ctx.fillRect(26, 22, 165, 42);
    ctx.strokeStyle = '#2ecc71';
    ctx.lineWidth = 3;
    ctx.strokeRect(26, 22, 165, 42);
    ctx.fillStyle = '#4ade80';
    ctx.font = 'bold 26px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SÄKRAD', 108, 44);

    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 3;
    ctx.strokeRect(battX, battY, battW, battH);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(battX + battW, battY + 7, 7, 16);
    ctx.fillStyle = pct > 20 ? '#2ecc71' : '#e74c3c';
    ctx.fillRect(battX + 4, battY + 4, Math.max(4, Math.round((battW - 8) * (pct / 100))), battH - 8);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 24px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(`${pct}%`, W - 26, 30);

    drawCrossedBox(ctx, 56, 94, 175, 108, !!c1Loaded, 'C1', false, false);
    drawCrossedBox(ctx, 281, 94, 175, 108, !!c2Loaded, 'C2', false, false);
    return;
  }

  if (isFunkMode) {
    ctx.fillStyle = '#FCBE00';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#050505';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, W - 10, H - 10);
    ctx.fillStyle = '#050505';
    ctx.font = 'bold 23px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('FUNK KONTROLL', 28, 30);
    ctx.strokeRect(battX, battY, battW, battH);
    ctx.fillRect(battX + battW, battY + 8, 7, 16);
    ctx.fillRect(battX + 5, battY + 5, Math.max(4, Math.round((battW - 10) * (pct / 100))), battH - 10);
    ctx.font = 'bold 24px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`${pct}%`, W - 26, 30);

    if (cycleSec > 0) {
      ctx.fillStyle = '#050505';
      ctx.fillRect(40, 84, W - 80, 128);
      ctx.fillStyle = '#FCBE00';
      ctx.font = 'bold 34px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('5 SEK CYKEL', W / 2, 126);
      ctx.font = 'bold 50px monospace';
      ctx.fillText(`${cycleSec} / 5 SEK`, W / 2, 176);
    } else {
      drawCrossedBox(ctx, 56, 88, 175, 112, !!c1Loaded, 'C1', activeCh === 1, true);
      drawCrossedBox(ctx, 281, 88, 175, 112, !!c2Loaded, 'C2', activeCh === 2, true);
    }
    return;
  }

  ctx.fillStyle = '#FCBE00';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#06080b';
  ctx.fillRect(14, 14, W - 28, H - 28);

  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(26, 22, 165, 42);
  ctx.strokeStyle = '#ff4757';
  ctx.lineWidth = 3;
  ctx.strokeRect(26, 22, 165, 42);
  ctx.fillStyle = '#ff6b81';
  ctx.font = 'bold 25px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('OSÄKRAD', 108, 44);

  ctx.strokeStyle = '#FCBE00';
  ctx.lineWidth = 4;
  ctx.strokeRect(battX, battY, battW, battH);
  ctx.fillStyle = '#FCBE00';
  ctx.fillRect(battX + battW, battY + 7, 7, 16);
  ctx.fillStyle = pct > 20 ? '#2ecc71' : '#e74c3c';
  ctx.fillRect(battX + 5, battY + 5, Math.max(4, Math.round((battW - 10) * (pct / 100))), battH - 10);

  ctx.fillStyle = '#FCBE00';
  ctx.font = 'bold 25px monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText(`${pct}%`, W - 26, 30);

  if (cycleSec > 0) {
    ctx.fillStyle = '#0b192c';
    ctx.fillRect(42, 82, W - 84, 132);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 5;
    ctx.strokeRect(42, 82, W - 84, 132);
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 28px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚡ ELCHOCK / CYKEL ⚡', W / 2, 118);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 52px monospace';
    ctx.fillText(`${cycleSec} / 5 SEK`, W / 2, 170);
    const barW = Math.round(((W - 116) * cycleSec) / 5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(58, 198, barW, 8);
  } else {
    drawCrossedBox(ctx, 56, 88, 175, 112, !!c1Loaded, 'C1', activeCh === 1, false);
    drawCrossedBox(ctx, 281, 88, 175, 112, !!c2Loaded, 'C2', activeCh === 2, false);
  }
}

export function renderGazeReticleCanvas(ctx, progress = 0, hovering = false) {
  const p = Math.max(0, Math.min(1, Number(progress) || 0));
  const S = 128;
  const cx = S / 2;
  const cy = S / 2;
  ctx.clearRect(0, 0, S, S);

  ctx.strokeStyle = hovering ? 'rgba(252, 190, 0, 0.35)' : 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.stroke();

  if (hovering && p > 0.01) {
    ctx.save();
    ctx.strokeStyle = '#FCBE00';
    ctx.shadowColor = '#FCBE00';
    ctx.shadowBlur = 10;
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, 34, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
    ctx.stroke();
    ctx.restore();
  }

  ctx.fillStyle = hovering ? '#FCBE00' : '#2ecc71';
  ctx.beginPath();
  ctx.arc(cx, cy, hovering ? 8 : 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#05070a';
  ctx.lineWidth = 2;
  ctx.stroke();
}

export function createCurvedMenuPlaneGeometry(width, height, radius = 2.0, segX = 24, segY = 2) {
  const geo = new THREE.PlaneGeometry(width, height, segX, segY);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const theta = vx / radius;
    const phi = vy / (radius * 1.5);
    const curvedX = radius * Math.sin(theta);
    const curvedZ = (radius - radius * Math.cos(theta)) + (radius * 0.25 * (1 - Math.cos(phi)));
    pos.setXYZ(i, curvedX, vy, curvedZ);
  }
  geo.computeVertexNormals();
  return geo;
}
