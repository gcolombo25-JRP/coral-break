import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createServer } from 'vite';

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

async function main() {
  const server = await createServer({
    logLevel: 'error',
    server: { middlewareMode: true },
    appType: 'custom',
  });

  try {
    const noiseMod = await server.ssrLoadModule('/src/game/noiseTexture.ts');
    const waveMod = await server.ssrLoadModule('/src/game/waveMath.ts');
    const barrelMod = await server.ssrLoadModule('/src/game/barrelController.ts');
    const gullMod = await server.ssrLoadModule('/src/game/seagull.ts');
    const qualityMod = await server.ssrLoadModule('/src/game/qualityController.ts');

    // 1. Noise Texture checks
    const tex = noiseMod.createWaveNoiseTexture(256);
    assert.equal(tex.image.width, 256, 'noise texture width should be 256');
    assert.equal(tex.image.height, 256, 'noise texture height should be 256');
    const data = tex.image.data;
    assert.equal(data.length, 256 * 256 * 4, 'noise texture should be RGBA8');
    for (let ch = 0; ch < 4; ch++) {
      let minV = 255;
      let maxV = 0;
      for (let i = ch; i < data.length; i += 4) {
        if (data[i] < minV) minV = data[i];
        if (data[i] > maxV) maxV = data[i];
      }
      assert.ok(minV < 40, `channel ${ch} min too high: ${minV}`);
      assert.ok(maxV > 200, `channel ${ch} max too low: ${maxV}`);
    }
    for (let ch = 0; ch < 3; ch++) {
      let colDiff = 0;
      let rowDiff = 0;
      for (let y = 0; y < 256; y++) {
        colDiff += Math.abs(data[(y * 256 + 0) * 4 + ch] - data[(y * 256 + 255) * 4 + ch]);
      }
      for (let x = 0; x < 256; x++) {
        rowDiff += Math.abs(data[x * 4 + ch] - data[(255 * 256 + x) * 4 + ch]);
      }
      assert.ok(colDiff / 256 < 25, `channel ${ch} horizontal seam diff too high: ${colDiff / 256}`);
      assert.ok(rowDiff / 256 < 25, `channel ${ch} vertical seam diff too high: ${rowDiff / 256}`);
    }
    tex.dispose();
    console.log('✓ noiseTexture.ts verified');

    // 2. waveMath checks (120+ samples across lifecycle & pinch)
    const row = {
      z: 0, worldZ: 0, time: 0, swellBoost: 0, surge: 0, env: 1,
      jack: 0, pitch: 0, collapse: 0, barrel: 0, lipWrap: 0,
      seamX: -15, seamY: 0, wallMeander: 0, chopAmp: 1, baseHeight: 6,
      wallCup: 0.4, spanX: 16.4, curlOn: 0, archRx: 2, archRy: 0.6,
      phiMax: Math.PI * 0.5, closeK: 0, faceMod: 1,
    };
    const rowPinched = { ...row };
    const outSurf = {
      pos: new THREE.Vector3(),
      normal: new THREE.Vector3(0, 1, 0),
      barrel: 0, pitch: 0, collapse: 0, foam: 0, insideBarrel: false,
    };
    const baseParams = {
      travelDist: 123.4,
      time: 4.5,
      waveHeight: 6.8,
      barrelStrength: 1.05,
      swellBoost: 0.2,
      peelZ: 4.0,
      peelWidth: 12.2,
      sectionEnergy: 1.24,
      collapseStrength: 0.72,
      lipWrapScale: 1.12,
    };

    const us = [0, 0.2, 0.42, 0.68, 0.85, 1.0];
    const zs = [-95, -72, -40, 0, 24];
    const amps = [0, 0.3, 0.65, 1];
    const pinches = [0, 0.5, 0.9];
    let sampleCount = 0;

    for (const lifeAmp of amps) {
      for (const barrelPinch of pinches) {
        for (const z of zs) {
          const p = { ...baseParams, lifeAmp, barrelPinch };
          waveMod.prepareWaveRow(z, p, row);
          assert.ok(Number.isFinite(row.baseHeight) && Number.isFinite(row.archRx), 'finite row');
          for (const u of us) {
            waveMod.sampleWaveSurface(u, z, p, outSurf);
            sampleCount++;
            assert.ok(
              Number.isFinite(outSurf.pos.x) && Number.isFinite(outSurf.pos.y) && Number.isFinite(outSurf.pos.z),
              `finite pos at u=${u}, z=${z}, amp=${lifeAmp}`
            );
            assert.ok(
              Number.isFinite(outSurf.normal.x) && Number.isFinite(outSurf.normal.y) && Number.isFinite(outSurf.normal.z),
              `finite normal at u=${u}, z=${z}, amp=${lifeAmp}`
            );
            if (lifeAmp === 0 || z === -95) {
              assert.ok(
                Math.abs(outSurf.pos.y - row.seamY) < 0.05,
                `expected flat seam at amp=${lifeAmp} z=${z} u=${u}: y=${outSurf.pos.y} seamY=${row.seamY}`
              );
            }
          }
        }
      }
    }
    assert.ok(sampleCount >= 120, `expected >=120 samples, got ${sampleCount}`);
    assert.equal(
      waveMod.isSurferInBarrel(0.42, 0, 0, { ...baseParams, lifeAmp: 0.25 }),
      false,
      'surfer should not be in barrel when lifeAmp=0.25'
    );
    waveMod.prepareWaveRow(0, { ...baseParams, lifeAmp: 1, barrelPinch: 0 }, row);
    waveMod.prepareWaveRow(0, { ...baseParams, lifeAmp: 1, barrelPinch: 0.8 }, rowPinched);
    assert.ok(rowPinched.archRx < row.archRx, `pinch should shrink archRx (${rowPinched.archRx} < ${row.archRx})`);
    assert.ok(rowPinched.archRy < row.archRy, `pinch should shrink archRy (${rowPinched.archRy} < ${row.archRy})`);

    // 2b. Full-wrap barrelClose check
    const rowOpen = { ...row };
    const rowClosed = { ...row };
    const lipPt = new THREE.Vector3();
    waveMod.prepareWaveRow(2.0, { ...baseParams, lifeAmp: 1, barrelPinch: 0.1, barrelClose: 0 }, rowOpen);
    waveMod.prepareWaveRow(2.0, { ...baseParams, lifeAmp: 1, barrelPinch: 0.1, barrelClose: 1 }, rowClosed);
    assert.ok(rowClosed.closeK > 0.5, `expected closeK > 0.5, got ${rowClosed.closeK}`);
    assert.ok(rowClosed.phiMax > rowOpen.phiMax, `expected closed phiMax (${rowClosed.phiMax}) > open phiMax (${rowOpen.phiMax})`);
    waveMod.sampleWaveRowPoint(1.0, rowClosed, lipPt);
    assert.ok(Math.abs(lipPt.y - rowClosed.seamY) < 0.35, `expected closed lip tip near seamY (${lipPt.y} vs ${rowClosed.seamY})`);

    // 2c. Unbroken backslope continuity check (curlOn === 0 joins seamY smoothly)
    const backRow = { ...row };
    const crestPt = new THREE.Vector3();
    const backPt = new THREE.Vector3();
    waveMod.prepareWaveRow(-40, { ...baseParams, peelZ: 20, lipWrapScale: 0.05, barrelStrength: 0.2, lifeAmp: 1.0 }, backRow);
    assert.equal(backRow.curlOn, 0, `expected unbroken shoulder curlOn=0, got ${backRow.curlOn}`);
    waveMod.sampleWaveRowPoint(0.68, backRow, crestPt);
    waveMod.sampleWaveRowPoint(1.0, backRow, backPt);
    assert.ok(backPt.x > crestPt.x + 5.0, `expected backslope to extend +X (${backPt.x} vs ${crestPt.x})`);
    assert.ok(Math.abs(backPt.y - backRow.seamY) < 0.12, `expected backslope end near seamY (${backPt.y} vs ${backRow.seamY})`);

    // 2d. Camera surface helpers accuracy check
    const helperRow = { ...row };
    const samplePt = new THREE.Vector3();
    waveMod.prepareWaveRow(4.0, { ...baseParams, lifeAmp: 1, barrelClose: 0.8 }, helperRow);
    const outerX = helperRow.seamX - 6.0;
    const expectedOuterY = waveMod.sampleOuterSwellHeight(outerX, helperRow.worldZ, helperRow.time, helperRow.swellBoost);
    assert.ok(Math.abs(waveMod.sampleWaterSurfaceYAtX(outerX, helperRow) - expectedOuterY) < 1e-6, 'outer swell Y mismatch');
    for (const u of [0.15, 0.38, 0.56, 0.68]) {
      waveMod.sampleWaveRowPoint(u, helperRow, samplePt);
      const yErr = Math.abs(waveMod.sampleWaterSurfaceYAtX(samplePt.x, helperRow) - samplePt.y);
      const xErr = Math.abs(waveMod.sampleFaceXAtY(samplePt.y, helperRow) - samplePt.x);
      assert.ok(yErr < 0.08, `sampleWaterSurfaceYAtX error too high at u=${u}: ${yErr}`);
      assert.ok(xErr < 0.08, `sampleFaceXAtY error too high at u=${u}: ${xErr}`);
    }
    console.log(`✓ waveMath.ts verified (${sampleCount} samples + close/backslope/helpers)`);

    // 3. BarrelController checks (500 deterministic runs: 6:4 long vs short sustain)
    const ctrl = new barrelMod.BarrelController();
    const rng = createRng(42);
    const archs = new Set();
    let minHold = Infinity;
    let maxHold = -Infinity;
    let longCount = 0;
    let shortCount = 0;
    let longHoldSum = 0;
    let shortHoldSum = 0;
    let maxShortHold = -Infinity;
    let minLongHold = Infinity;
    let sawReopen = false;
    let sawSpit = false;
    const bOut = {
      subPhase: 'none', archetype: 'classic_tube', lengthClass: 'long', active: false, completed: false,
      nextSectionHint: 'peeling', targetPeelZ: 0, targetPeelWidth: 12, targetEnergy: 1,
      targetCollapse: 0.7, targetLipWrap: 0.6, peelLerp: 1, barrelPhase: 0, barrelPinch: 0,
      barrelSpit: 0, barrelCeilingRib: 0.7, holdSeconds: 0, spitTriggered: false, reopenTriggered: false, barrelClose: 0,
    };
    let fullWrapRuns = 0;
    let fullWrapReached = 0;
    let partialOverflow = 0;

    for (let r = 0; r < 500; r++) {
      const waveSet = 1 + (r % 4);
      const swellBoost = (r % 5) * 0.2;
      ctrl.start(waveSet, swellBoost, 10, rng);
      let elapsed = 0;
      let completed = false;
      let maxClose = 0;
      for (let step = 0; step < 30 * 30; step++) {
        const dt = 1 / 30;
        elapsed += dt;
        ctrl.step(
          { dt, elapsedTime: elapsed, inBarrel: r % 2 === 0, surferSpeed: 28, baseSpeed: 24, crouching: r % 3 === 0, waveSet, swellBoost },
          bOut,
          rng
        );
        archs.add(bOut.archetype);
        if (bOut.barrelClose > maxClose) maxClose = bOut.barrelClose;
        assert.ok(Number.isFinite(bOut.barrelPinch) && Number.isFinite(bOut.targetPeelZ), 'finite barrel out');
        if (bOut.reopenTriggered) sawReopen = true;
        if (bOut.spitTriggered) sawSpit = true;
        if (bOut.completed) {
          completed = true;
          break;
        }
      }
      assert.ok(completed, `barrel run ${r} did not complete within 30s`);
      if (ctrl.isFullWrap()) {
        fullWrapRuns++;
        if (maxClose >= 0.8) fullWrapReached++;
      } else if (maxClose > 0.9) partialOverflow++;
      assert.equal(bOut.lengthClass, ctrl.getLengthClass(), 'lengthClass mismatch');
      if (bOut.lengthClass === 'long') {
        longCount++;
        longHoldSum += bOut.holdSeconds;
        if (bOut.holdSeconds < minLongHold) minLongHold = bOut.holdSeconds;
      } else {
        shortCount++;
        shortHoldSum += bOut.holdSeconds;
        if (bOut.holdSeconds > maxShortHold) maxShortHold = bOut.holdSeconds;
      }
      if (bOut.holdSeconds < minHold) minHold = bOut.holdSeconds;
      if (bOut.holdSeconds > maxHold) maxHold = bOut.holdSeconds;
    }
    const longRatio = longCount / 500;
    const shortMean = shortHoldSum / Math.max(1, shortCount);
    const longMean = longHoldSum / Math.max(1, longCount);
    assert.equal(archs.size, 4, `expected all 4 archetypes, got ${[...archs].join(',')}`);
    assert.ok(longRatio >= 0.54 && longRatio <= 0.66, `expected long ratio near 0.60, got ${longRatio.toFixed(3)}`);
    assert.ok(shortMean < 3.8, `expected shortMean < 3.8, got ${shortMean.toFixed(2)}`);
    assert.ok(longMean > 6.5, `expected longMean > 6.5, got ${longMean.toFixed(2)}`);
    assert.ok(maxShortHold < 4.5, `expected maxShortHold < 4.5, got ${maxShortHold.toFixed(2)}`);
    assert.ok(minLongHold >= 5.0, `expected minLongHold >= 5.0, got ${minLongHold.toFixed(2)}`);
    const fwRatio = fullWrapRuns / 500;
    assert.ok(fwRatio >= 0.35 && fwRatio <= 0.7, `expected fullWrap ratio 0.35-0.7, got ${fwRatio.toFixed(3)}`);
    assert.ok(fullWrapReached / Math.max(1, fullWrapRuns) > 0.6, `fullWrap barrels should reach barrelClose>=0.8 (${fullWrapReached}/${fullWrapRuns})`);
    console.log(`fullWrap ratio ${fwRatio.toFixed(3)}, reached>=0.8: ${fullWrapReached}/${fullWrapRuns}, partial>0.9: ${partialOverflow}`);
    assert.ok(sawReopen, 'expected reopening to trigger');
    assert.ok(sawSpit, 'expected spitTriggered to fire');

    // 3b. Wave section transitions (1,000 trials: 8:2 barrel spawn ratio)
    const sectionRng = createRng(1337);
    let jackBarrel = 0;
    let peelBarrel = 0;
    for (let i = 0; i < 1000; i++) {
      const fromJack = barrelMod.pickNextWaveSection('jacking', sectionRng);
      assert.ok(fromJack === 'barrel' || fromJack === 'peeling', `unexpected jacking next: ${fromJack}`);
      if (fromJack === 'barrel') jackBarrel++;

      const fromPeel = barrelMod.pickNextWaveSection('peeling', sectionRng);
      assert.ok(
        fromPeel === 'barrel' || fromPeel === 'jacking' || fromPeel === 'shoulder',
        `unexpected peeling next: ${fromPeel}`
      );
      if (fromPeel === 'barrel') peelBarrel++;

      assert.equal(barrelMod.pickNextWaveSection('shoulder', sectionRng), 'jacking');
      assert.equal(barrelMod.pickNextWaveSection('dissipating', sectionRng), 'forming');
      const fromForm = barrelMod.pickNextWaveSection('forming', sectionRng);
      assert.ok(fromForm === 'jacking' || fromForm === 'shoulder', `unexpected forming next: ${fromForm}`);
      const fromClose = barrelMod.pickNextWaveSection('closeout', sectionRng);
      assert.ok(
        fromClose === 'dissipating' || fromClose === 'peeling' || fromClose === 'shoulder',
        `unexpected closeout next: ${fromClose}`
      );
    }
    const jackRatio = jackBarrel / 1000;
    const peelRatio = peelBarrel / 1000;
    assert.ok(jackRatio >= 0.75 && jackRatio <= 0.85, `expected jacking barrel ratio near 0.80, got ${jackRatio.toFixed(3)}`);
    assert.ok(peelRatio >= 0.75 && peelRatio <= 0.85, `expected peeling barrel ratio near 0.80, got ${peelRatio.toFixed(3)}`);
    console.log(
      `✓ barrelController.ts verified (long:short=${longCount}:${shortCount} [${(longRatio * 100).toFixed(1)}%], shortMean=${shortMean.toFixed(2)}s [max ${maxShortHold.toFixed(2)}s], longMean=${longMean.toFixed(2)}s [min ${minLongHold.toFixed(2)}s], hold ${minHold.toFixed(2)}s..${maxHold.toFixed(2)}s, spawn jack=${(jackRatio * 100).toFixed(1)}% peel=${(peelRatio * 100).toFixed(1)}%)`
    );

    // 4. Seagull checks
    const flock = gullMod.createSeagulls();
    assert.ok(flock.mesh instanceof THREE.InstancedMesh, 'seagulls must be a single InstancedMesh');
    assert.ok(
      flock.triangleCount >= 450 && flock.triangleCount <= 950,
      `expected triangleCount in [450, 950], got ${flock.triangleCount}`
    );
    const partAttr = flock.mesh.geometry.attributes.aPartData;
    const posAttr = flock.mesh.geometry.attributes.position;
    const nrmAttr = flock.mesh.geometry.attributes.normal;
    const partsSeen = new Set();
    let bodyDotSum = 0;
    let bodyDotCnt = 0;
    let headDotSum = 0;
    let headDotCnt = 0;

    for (let i = 0; i < partAttr.count; i++) {
      const partId = Math.round(partAttr.getX(i));
      partsSeen.add(partId);
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const nx = nrmAttr.getX(i);
      const ny = nrmAttr.getY(i);
      const nz = nrmAttr.getZ(i);
      if (partId === 0) {
        bodyDotSum += x * nx + y * ny + z * nz;
        bodyDotCnt++;
      } else if (partId === 1) {
        const dx = x;
        const dy = y - 0.145;
        const dz = z + 0.45;
        if (Math.hypot(dx, dy, dz) < 0.17) {
          headDotSum += dx * nx + dy * ny + dz * nz;
          headDotCnt++;
        }
      }
    }
    for (const pId of [0, 1, 2, 3, 4]) {
      assert.ok(partsSeen.has(pId), `missing seagull partId ${pId}`);
    }
    assert.ok(bodyDotSum / bodyDotCnt > 0, `body normals inverted: avg dot ${bodyDotSum / bodyDotCnt}`);
    assert.ok(headDotSum / headDotCnt > 0, `head normals inverted: avg dot ${headDotSum / headDotCnt}`);
    assert.ok(flock.mesh.geometry.attributes.color, 'missing vertex colors');

    const surferPos = new THREE.Vector3(0, 2, 0);
    for (let f = 0; f < 10; f++) {
      flock.update(f * (1 / 60), 1 / 60, 26, baseParams, surferPos, 16);
    }
    const matArr = flock.mesh.instanceMatrix.array;
    for (let i = 0; i < matArr.length; i++) {
      assert.ok(Number.isFinite(matArr[i]), `non-finite matrix entry at ${i}`);
    }
    flock.dispose();
    console.log(
      `✓ seagull.ts verified (${flock.triangleCount} tris, bodyDot=${(bodyDotSum / bodyDotCnt).toFixed(3)}, headDot=${(headDotSum / headDotCnt).toFixed(3)})`
    );

    // 5. QualityController checks
    const qc = new qualityMod.QualityController({ isLowSpec: false, deviceDpr: 2.0 });
    assert.equal(qc.settings.tier, 3, 'desktop should start at tier 3');
    assert.equal(qc.settings.foamPrimaryCount, 116, 'tier 3 foamPrimaryCount should be 116');
    const qcLow = new qualityMod.QualityController({ isLowSpec: true, deviceDpr: 1.0, initialTier: 0 });
    assert.equal(qcLow.settings.foamPrimaryCount, 46, 'tier 0 foamPrimaryCount should be 46');
    let downgraded = false;
    for (let i = 0; i < 80; i++) {
      if (qc.recordFrame(0.025, true)) downgraded = true;
    }
    assert.ok(downgraded, 'should downgrade after >1.5s of 25ms frames');
    assert.equal(qc.settings.tier, 2, 'should step down exactly 1 tier');
    const pendingDown = qc.consumePendingDpr();
    assert.ok(pendingDown !== null && pendingDown <= 1.25, `expected deferred DPR <= 1.25, got ${pendingDown}`);
    assert.equal(qc.consumePendingDpr(), null, 'pending DPR should clear after consume');

    let upgraded = false;
    for (let i = 0; i < 900; i++) {
      if (qc.recordFrame(0.010, true)) upgraded = true;
    }
    assert.ok(upgraded, 'should upgrade after >8s of 10ms frames');
    assert.equal(qc.settings.tier, 3, 'should recover back to tier 3');
    console.log('✓ qualityController.ts verified');

    // 6. ParticleSystem checks (shared noiseTexture, aSeed attribute, 5 kinds lifecycle, non-owned dispose)
    const particlesMod = await server.ssrLoadModule('/src/game/particles.ts');
    const sharedTex = noiseMod.createWaveNoiseTexture(64);
    let sharedDisposed = false;
    const origDispose = sharedTex.dispose.bind(sharedTex);
    sharedTex.dispose = () => {
      sharedDisposed = true;
      origDispose();
    };
    const ps = particlesMod.createParticleSystem(sharedTex);
    assert.ok(ps.points instanceof THREE.Points, 'particles.points must be THREE.Points');
    for (const attrName of ['aSeed', 'aSize', 'aKind', 'aLife']) {
      assert.ok(ps.points.geometry.attributes[attrName], `missing particle attr ${attrName}`);
    }
    const origin = new THREE.Vector3(-8, 0.2, 2);
    for (const kind of ['mist', 'drop', 'spark', 'foam', 'bubble']) {
      ps.burst({ pos: origin, count: 4, speed: 5, spread: 1.2, upward: 0.6, life: 0.25, size: 0.8, color: 0xffffff, kind });
    }
    ps.update(0.05, 22);
    const pPos = ps.points.geometry.attributes.position;
    const pSize = ps.points.geometry.attributes.aSize;
    let activeCount = 0;
    for (let i = 0; i < 20; i++) {
      assert.ok(Number.isFinite(pPos.getX(i)) && Number.isFinite(pPos.getY(i)) && Number.isFinite(pPos.getZ(i)), 'finite particle pos');
      if (pSize.getX(i) > 0) activeCount++;
    }
    assert.ok(activeCount === 20, `expected 20 active particles, got ${activeCount}`);
    for (let f = 0; f < 40; f++) {
      ps.update(0.05, 22);
    }
    let remaining = 0;
    for (let i = 0; i < 20; i++) {
      if (pSize.getX(i) > 0) remaining++;
    }
    assert.equal(remaining, 0, `expected all particles decayed to 0, got ${remaining}`);
    ps.dispose();
    assert.equal(sharedDisposed, false, 'ParticleSystem.dispose() must not dispose shared noiseTexture');
    origDispose();
    console.log('✓ particles.ts verified (5 kinds, aSeed, decay, shared texture ownership)');

    // 7. Speed-responsive barrel collapse escape check
    let fastPeelZ = 0;
    let slowPeelZ = 0;
    let foundClampSpit = false;
    for (let seed = 1; seed < 80; seed++) {
      const cFast = new barrelMod.BarrelController();
      const cSlow = new barrelMod.BarrelController();
      const rFast = createRng(seed * 97 + 11);
      const rSlow = createRng(seed * 97 + 11);
      cFast.start(3, 0.3, 10, rFast);
      cSlow.start(3, 0.3, 10, rSlow);
      const oFast = { ...bOut };
      const oSlow = { ...bOut };
      for (let s = 0; s < 900; s++) {
        cFast.step({ dt: 1 / 30, elapsedTime: s / 30, inBarrel: true, surferSpeed: 40, baseSpeed: 28, crouching: true, waveSet: 3, swellBoost: 0.3 }, oFast, rFast);
        cSlow.step({ dt: 1 / 30, elapsedTime: s / 30, inBarrel: true, surferSpeed: 20, baseSpeed: 28, crouching: false, waveSet: 3, swellBoost: 0.3 }, oSlow, rSlow);
        if (oFast.subPhase === 'collapsing' && oSlow.subPhase === 'collapsing' && oFast.nextSectionHint === 'closeout') {
          for (let k = 0; k < 18; k++) {
            cFast.step({ dt: 1 / 30, elapsedTime: (s + k) / 30, inBarrel: true, surferSpeed: 42, baseSpeed: 28, crouching: true, waveSet: 3, swellBoost: 0.3 }, oFast, rFast);
            cSlow.step({ dt: 1 / 30, elapsedTime: (s + k) / 30, inBarrel: true, surferSpeed: 19, baseSpeed: 28, crouching: false, waveSet: 3, swellBoost: 0.3 }, oSlow, rSlow);
          }
          fastPeelZ = oFast.targetPeelZ;
          slowPeelZ = oSlow.targetPeelZ;
          foundClampSpit = true;
          break;
        }
        if (oFast.completed || oSlow.completed) break;
      }
      if (foundClampSpit) break;
    }
    assert.ok(foundClampSpit, 'expected to test a clamp_spit collapse run');
    assert.ok(
      fastPeelZ > slowPeelZ + 0.8,
      `fast tucked surfer should hold collapse front further behind (${fastPeelZ.toFixed(2)} > ${slowPeelZ.toFixed(2)})`
    );
    console.log(`✓ speed-responsive barrel escape verified (fast peelZ=${fastPeelZ.toFixed(2)} vs slow peelZ=${slowPeelZ.toFixed(2)})`);

    console.log('ALL REALISM CHECKS PASSED');
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
