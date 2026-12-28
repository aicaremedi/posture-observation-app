/**
 * 写真・動画から、測って言える事実だけを文にする部品。
 *
 *  measure(blob, type) … 体の点の位置を読む（写真は1枚、動画は0.1秒ごと）
 *  describe(data, …)   … 点の位置から文を作る
 *
 * 自動でも手動でも、この2つを同じ順に通る。文は必ず「残した点の位置」から作るので、
 * あとから計算し直しても、残した記録と同じ文になる。
 * 良し悪しや病気のことは書かない。向きが合わず確かに言えない数字は、出さない。
 */
const Analysis = (() => {
  const VERSION = 1;
  const SAMPLES_PER_SEC = 10;
  const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5.1675469404/';

  // 残す点（名前と、骨格の部品での番号）。L・R は、映っている本人の左・右
  const POINTS = [
    ['nose', 0], ['earL', 7], ['earR', 8],
    ['shoulderL', 11], ['shoulderR', 12], ['elbowL', 13], ['elbowR', 14], ['wristL', 15], ['wristR', 16],
    ['hipL', 23], ['hipR', 24], ['kneeL', 25], ['kneeR', 26], ['ankleL', 27], ['ankleR', 28],
  ];
  const SIDE_NAME = { L: '左', R: '右' };
  const SIDE_COLOR = { L: '#2563eb', R: '#dc2626' };
  const CENTER_COLOR = '#0f9f6e';

  const SEEN = 0.6;           // 点の確かさがこれより低いときは、角度に使わない
  const FRONT_WIDTH = 0.55;   // 肩はば÷胴の長さ。これより広ければ、正面か後ろ向き
  const SIDE_WIDTH = 0.3;     // これより狭ければ、横向き。間は、ななめ
  const LYING = 65;           // 胴がこれより倒れていたら、寝た姿勢
  const SMALL_ANGLE = 3;      // これより小さい角度の差は、あると言わない（同じ姿勢でも読み方が2°ほどずれるため）
  const SMALL_MOVE = 2;       // 重心の動きが身長の2%より小さいときは、動いたと言わない
  const STANDING_LEGS = 1.35; // 腰から足首までの高さ÷胴の長さ。立つと約1.7、座ると約0.85

  // 腰の高さの変わり方を、すねの長さを1として見る（立つと約2、座ると約1）
  const STAND_RISE = 0.45;
  const SIT_RISE = 0.25;
  const MIDWAY_RISE = 0.15;
  const SETTLED = 0.08;

  // ----- 小さな計算 -----
  const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const between = (a, b, ratio) => ({ x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const degrees = rad => rad * 180 / Math.PI;
  const max = values => values.reduce((a, b) => Math.max(a, b), -Infinity);
  const min = values => values.reduce((a, b) => Math.min(a, b), Infinity);

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const half = sorted.length >> 1;
    return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
  }

  /** 前後とのまん中の値にそろえ、1こまだけの読みちがいを消す */
  function steady(values, reach = 1) {
    return values.map((_, i) => median(values.slice(Math.max(0, i - reach), i + reach + 1)));
  }

  /** b の関節がどれだけ曲がっているか（まっすぐが0度） */
  function bend(a, b, c) {
    const one = Math.atan2(a.y - b.y, a.x - b.x);
    const two = Math.atan2(c.y - b.y, c.x - b.x);
    let angle = Math.abs(degrees(one - two));
    if (angle > 180) angle = 360 - angle;
    return 180 - angle;
  }

  // ----- 1こまを読む -----
  function readFrame(sample, w, h) {
    if (!sample.p) return null;
    const at = {};
    POINTS.forEach(([name], i) => {
      const [x, y, v] = sample.p[i];
      at[name] = { x: x * w, y: y * h, v };
    });
    const seen = (...names) => names.every(name => at[name].v >= SEEN);
    if (!seen('shoulderL', 'hipL') && !seen('shoulderR', 'hipR')) return null;

    const shoulder = middle(at.shoulderL, at.shoulderR);
    const hip = middle(at.hipL, at.hipR);
    const trunk = distance(shoulder, hip);
    if (trunk < 0.03 * h) return null;
    const lean = degrees(Math.atan2(shoulder.x - hip.x, hip.y - shoulder.y)); // 画面の右へ倒れると＋
    const width = distance(at.shoulderL, at.shoulderR) / trunk;

    const f = { t: sample.t, at, seen, shoulder, hip, trunk, lean };
    f.view = Math.abs(lean) > LYING ? 'lying' : width >= FRONT_WIDTH ? 'front' : width <= SIDE_WIDTH ? 'side' : 'diagonal';
    if (f.view === 'front' && !seen('shoulderL', 'shoulderR', 'hipL', 'hipR')) f.view = 'diagonal';

    if (f.view === 'front') {
      f.back = at.shoulderL.x < at.shoulderR.x;
      f.leftward = f.back ? -1 : 1; // 本人の左が、画面のどちら側か
    }
    if (f.view === 'side') {
      const nose = at.nose.x - middle(at.earL, at.earR).x;
      f.forward = Math.abs(nose) > 0.04 * trunk ? Math.sign(nose) : 0; // 顔の向き。分からなければ0
      f.near = f.forward > 0 ? 'R' : f.forward < 0 ? 'L' : null;       // カメラに近い側
    }
    f.legs = ['L', 'R'].filter(s => ['hip', 'knee', 'ankle'].every(part => at[part + s].v >= 0.5));
    f.bodyPx = bodyHeightInPicture(f);
    f.com = centerOfMass(f);
    return f;
  }

  /**
   * 映像の中での身長（点の間の長さから逆算）。
   * 体の部分の長さの割合は Drillis & Contini：胴 0.288、もも 0.245、すね 0.246（身長＝1）
   */
  function bodyHeightInPicture(f) {
    const byTrunk = f.trunk / 0.288;
    if (!f.legs.length) return byTrunk;
    const length = (a, b) => f.legs.reduce((sum, s) => sum + distance(f.at[a + s], f.at[b + s]), 0) / f.legs.length;
    const thigh = length('hip', 'knee');
    const shin = length('knee', 'ankle');
    if (thigh < 0.8 * shin) return byTrunk; // 正面から見た座位では、ももが短く映る
    return (f.trunk + thigh + shin) / 0.779;
  }

  /**
   * 重心の目安。体の部分ごとの重さの割合と、その部分の中での位置（Winter の表）を使う。
   * 隠れて見えない腕や脚は、見えている側と同じとみなす
   */
  function centerOfMass(f) {
    if (!f.legs.length) return null;
    const { at } = f;
    const pick = (part, s) => {
      const other = s === 'L' ? 'R' : 'L';
      return at[part + s].v >= 0.5 || at[part + other].v < 0.5 ? at[part + s] : at[part + other];
    };
    const parts = [
      [0.081, middle(at.earL, at.earR)],
      [0.497, middle(f.shoulder, f.hip)],
    ];
    ['L', 'R'].forEach(s => {
      const leg = f.legs.includes(s) ? s : f.legs[0];
      parts.push(
        [0.028, between(pick('shoulder', s), pick('elbow', s), 0.436)],
        [0.022, between(pick('elbow', s), pick('wrist', s), 0.682)],
        [0.100, between(at['hip' + leg], at['knee' + leg], 0.433)],
        [0.061, between(at['knee' + leg], at['ankle' + leg], 0.606)],
      );
    });
    return parts.reduce((sum, [weight, p]) => ({ x: sum.x + weight * p.x, y: sum.y + weight * p.y }), { x: 0, y: 0 });
  }

  // ----- 文にする -----
  const about = value => `約${Math.round(value)}°`;
  const seconds = value => `${value.toFixed(1)}秒`;

  /** 身長の何%かを、身長が分かればcmでも言う */
  function lengthText(percent, height) {
    return height ? `約${Math.round(percent * height / 100)}cm` : `身長の約${Math.round(percent)}%`;
  }
  const smallMoveText = height => height ? `${Math.ceil(SMALL_MOVE * height / 100)}cm` : `身長の${SMALL_MOVE}%`;

  function tiltRow(label, degreesLeftLow) {
    const size = Math.abs(degreesLeftLow);
    return [label, size < SMALL_ANGLE ? `ほとんどない（${SMALL_ANGLE}°より小さい）` : `${degreesLeftLow > 0 ? '左' : '右'}が低い ${about(size)}`];
  }

  /** 左右の点を結んだ線のかたむき。本人の左が低いと＋ */
  function tilt(f, part) {
    const left = f.at[part + 'L'];
    const right = f.at[part + 'R'];
    return degrees(Math.atan2(left.y - right.y, Math.abs(left.x - right.x)));
  }

  const sideLean = f => f.lean * f.leftward;    // 本人の左へ倒れると＋
  const forwardLean = f => f.lean * f.forward;  // 前へ倒れると＋
  const nearLegSeen = f => f.near && f.seen('hip' + f.near, 'knee' + f.near, 'ankle' + f.near);
  const kneeBend = f => bend(f.at['hip' + f.near], f.at['knee' + f.near], f.at['ankle' + f.near]);
  const hipBend = f => bend(f.at['shoulder' + f.near], f.at['hip' + f.near], f.at['knee' + f.near]);

  function leanText(value, plus, minus) {
    return Math.abs(value) < SMALL_ANGLE ? `ほぼまっすぐ（${SMALL_ANGLE}°より小さい）` : `${value > 0 ? plus : minus}へ ${about(Math.abs(value))}`;
  }

  /** 動画の中で、体がどちらへどれだけ倒れたか */
  function leanRangeText(values, plus, minus) {
    const lean = steady(values);
    const [low, high] = [min(lean), max(lean)];
    const one = (value, side) => `${side}へ 最大で${about(Math.abs(value))}`;
    const parts = [];
    if (high >= SMALL_ANGLE) parts.push(one(high, plus));
    if (low <= -SMALL_ANGLE) parts.push(one(low, minus));
    return parts.join('、') || `ほぼまっすぐのまま（${SMALL_ANGLE}°より小さい）`;
  }

  function describePhoto(f, height) {
    const views = { front: f.back ? '後ろから' : '正面から', side: '横から', diagonal: 'ななめから', lying: '寝た姿勢' };
    const rows = [['写っている向き', views[f.view]]];
    if (f.view === 'front') {
      rows.push(tiltRow('肩の高さの左右差', tilt(f, 'shoulder')), tiltRow('骨盤の高さの左右差', tilt(f, 'hip')));
      rows.push(['体のかたむき', leanText(sideLean(f), '左', '右')]);
    }
    if (f.view === 'side') {
      if (f.forward) rows.push(['体のかたむき', leanText(forwardLean(f), '前', '後ろ')]);
      if (nearLegSeen(f)) {
        rows.push([`${SIDE_NAME[f.near]}ひざの曲がり`, about(kneeBend(f))]);
        if (f.seen('shoulder' + f.near)) rows.push([`${SIDE_NAME[f.near]}の股関節の曲がり`, about(hipBend(f))]);
      }
    }
    // 重心の位置は、立っていて両足が見えるときだけ言える
    const feet = middle(f.at.ankleL, f.at.ankleR);
    const direction = f.view === 'front' ? f.leftward : f.view === 'side' ? f.forward : 0;
    if (direction && f.com && f.legs.length === 2 && (feet.y - f.hip.y) / f.trunk > STANDING_LEGS) {
      const percent = (f.com.x - feet.x) * direction / f.bodyPx * 100;
      const [base, plus, minus] = f.view === 'front' ? ['両足のまん中', '左', '右'] : ['両足のくるぶし', '前', '後ろ'];
      rows.push(['重心の目安の位置', Math.abs(percent) < SMALL_MOVE
        ? `${base}の、ほぼ真上（ずれは${smallMoveText(height)}より小さい）`
        : `${base}より${percent > 0 ? plus : minus}へ ${lengthText(Math.abs(percent), height)}`]);
    }
    const notes = [];
    if (f.view === 'diagonal') notes.push('ななめから写っているので、角度は出していません。正面か真横から撮ると出せます。');
    if (f.view === 'lying') notes.push('寝た姿勢では、数字を出していません。');
    return { rows, notes };
  }

  /** 立ち座りを数える。frames は時間の順 */
  function countStands(frames) {
    const points = frames.filter(f => f.legs.length && f.view !== 'lying').map(f => {
      const mean = pick => f.legs.reduce((sum, s) => sum + pick(s), 0) / f.legs.length;
      return {
        t: f.t,
        up: mean(s => f.at['ankle' + s].y - f.at['hip' + s].y),
        shin: mean(s => distance(f.at['knee' + s], f.at['ankle' + s])),
      };
    });
    if (points.length < 5) return { stands: [], midway: false };
    const shins = steady(points.map(p => p.shin), 5);
    const up = steady(points.map((p, i) => p.up / Math.max(shins[i], 1)));

    const crossings = []; // 立った所と、座った所
    let seat = up[0];
    let standing = false;
    up.forEach((value, i) => {
      if (!standing && value < seat) seat = value;
      if (!standing && value - seat > STAND_RISE) { standing = true; crossings.push({ up: i, down: null }); }
      else if (standing && value - seat < SIT_RISE) { standing = false; seat = value; crossings[crossings.length - 1].down = i; }
    });

    const lowest = (from, to) => min(up.slice(from, to + 1));
    const stands = crossings.map((c, n) => {
      const from = n ? crossings[n - 1].down : 0;
      const before = lowest(from, c.up);
      let start = c.up;
      while (start > from && up[start] > before + SETTLED) start--;
      const lastUp = c.down === null ? up.length - 1 : c.down;
      const top = max(up.slice(c.up, lastUp + 1));
      let stood = c.up;
      while (stood < lastUp && up[stood] < top - SETTLED) stood++;
      let sat = null;
      if (c.down !== null) {
        const until = n + 1 < crossings.length ? crossings[n + 1].up : up.length - 1;
        const after = lowest(c.down, until);
        sat = c.down;
        while (sat < until && up[sat] > after + SETTLED) sat++;
      }
      return { start: points[start].t, stood: points[stood].t, sat: sat === null ? null : points[sat].t };
    });
    return { stands, midway: !standing && up[up.length - 1] - seat > MIDWAY_RISE };
  }

  function standRows(frames) {
    const { stands, midway } = countStands(frames);
    if (!stands.length) return [];
    const rows = [['立ち上がった回数', `${stands.length}回${midway ? '（このほか、途中まで上がった所で終わり）' : ''}`]];
    const last = stands[stands.length - 1];
    if (stands.length > 1 && last.sat !== null) {
      rows.push(['腰が上がり始めてから、最後に座るまで', seconds(last.sat - stands[0].start)]);
    }
    const whole = stands.filter(s => s.sat !== null).map(s => (s.sat - s.start).toFixed(1));
    if (whole.length) rows.push(['立って座るまで（1回ずつ）', `${whole.join(' ／ ')}秒`]);
    if (stands.length === 1) rows.push(['腰が上がり始めてから、立ちきるまで', seconds(stands[0].stood - stands[0].start)]);
    return rows;
  }

  /** 重心の動きを、床についている足を基準に見る。カメラが動いても、足との差は変わらない */
  function moveRows(frames, height) {
    const usable = frames.filter(f => f.com && f.legs.length === 2);
    if (usable.length < SAMPLES_PER_SEC) return [];
    const body = steady(usable.map(f => f.bodyPx), 5);
    const range = values => { const s = steady(values); return max(s) - min(s); };
    const gapX = usable.map((f, i) => (f.at.ankleL.x - f.at.ankleR.x) / body[i] * 100);
    const gapY = usable.map((f, i) => (f.at.ankleL.y - f.at.ankleR.y) / body[i] * 100);

    let foot = null;
    if (range(gapX) < 6 && range(gapY) < 6) foot = f => middle(f.at.ankleL, f.at.ankleR);
    else if (min(steady(gapY)) > 3) foot = f => f.at.ankleL;   // ずっと左足だけが下＝左足で立っている
    else if (max(steady(gapY)) < -3) foot = f => f.at.ankleR;

    const rows = [];
    const text = percent => percent < SMALL_MOVE ? `ほとんど動いていない（${smallMoveText(height)}より小さい）` : lengthText(percent, height);
    if (foot) {
      const across = range(usable.map((f, i) => (f.com.x - foot(f).x) / body[i] * 100));
      rows.push([usable[0].view === 'front' ? '重心の目安の、左右の動き' : '重心の目安の、前後の動き', text(across)]);
    }
    const ground = f => foot ? foot(f).y : Math.max(f.at.ankleL.y, f.at.ankleR.y);
    rows.push(['重心の目安の、上下の動き', text(range(usable.map((f, i) => (ground(f) - f.com.y) / body[i] * 100)))]);
    return rows;
  }

  function viewRows(view, frames, height) {
    const rows = [];
    if (view === 'front') {
      rows.push(tiltRow('肩の高さの左右差（まん中の値）', median(frames.map(f => tilt(f, 'shoulder')))));
      rows.push(tiltRow('骨盤の高さの左右差（まん中の値）', median(frames.map(f => tilt(f, 'hip')))));
      rows.push(['体のかたむき', leanRangeText(frames.map(sideLean), '左', '右')]);
    } else {
      const facing = frames.filter(f => f.forward);
      if (facing.length >= 3) rows.push(['体のかたむき', leanRangeText(facing.map(forwardLean), '前', '後ろ')]);
      ['L', 'R'].forEach(side => {
        const legs = frames.filter(f => f.near === side && nearLegSeen(f));
        if (legs.length < 3) return;
        const knee = steady(legs.map(kneeBend));
        const hip = steady(legs.map(hipBend));
        rows.push([`${SIDE_NAME[side]}ひざの曲がり`, `いちばん伸びた時 ${about(min(knee))}、いちばん曲がった時 ${about(max(knee))}`]);
        rows.push([`${SIDE_NAME[side]}の股関節の曲がり`, `いちばん伸びた時 ${about(min(hip))}、いちばん曲がった時 ${about(max(hip))}`]);
      });
    }
    return rows.concat(moveRows(frames, height));
  }

  function describeVideo(data, range, height) {
    const [from, to] = range || [0, data.duration];
    const rows = [['時間', `${seconds(to - from)}${range ? `（${seconds(from)}の所から ${seconds(to)}の所まで）` : ''}`]];
    const notes = [];
    if (!data.samples) return { rows, notes };

    const inside = data.samples.filter(s => s.t >= from - 0.001 && s.t <= to + 0.001);
    const frames = inside.map(s => readFrame(s, data.w, data.h)).filter(Boolean);
    if (frames.length < Math.max(3, inside.length * 0.3)) {
      notes.push('体が映っている時間が短いので、数字は出していません。頭から足先まで映すと出せます。');
      return { rows, notes };
    }
    if (frames.length < inside.length * 0.9) {
      notes.push(`体を読み取れたのは、${seconds(to - from)}のうち約${seconds((to - from) * frames.length / inside.length)}です。`);
    }
    rows.push(...standRows(frames));

    const shown = [['front', '正面か後ろを向いている間'], ['side', '横を向いている間']]
      .map(([view, title]) => ({ view, title, frames: frames.filter(f => f.view === view) }))
      .filter(g => g.frames.length >= SAMPLES_PER_SEC && g.frames.length >= frames.length * 0.2);
    shown.forEach(g => rows.push([g.title, `約${seconds(g.frames.length / SAMPLES_PER_SEC)}`], ...viewRows(g.view, g.frames, height)));
    if (!shown.length) notes.push('正面や真横を向いている時間が短いので、角度は出していません。');
    return { rows, notes };
  }

  /**
   * 点の位置から文を作る。1行に1つ「項目：中身」。
   * @param data   measure の結果。体を調べていない動画は samples なし（時間だけを言う）
   * @param range  動画で計る範囲 [始め, 終わり]（秒）。無ければ全部
   * @param height 身長（cm）。無ければ、長さは身長の何%かで言う
   */
  function describe(data, { range = null, height = null } = {}) {
    let result;
    if (data.kind === 'video') {
      result = describeVideo(data, range, height);
    } else {
      const frame = data.samples && readFrame(data.samples[0], data.w, data.h);
      result = frame ? describePhoto(frame, height)
        : { rows: [], notes: ['体を読み取れなかったので、数字は出していません。頭から足先まで、1人だけを写すと出せます。'] };
    }
    const lines = result.rows.map(([label, value]) => `${label}：${value}`);
    return [...lines, ...result.notes.map(n => `※ ${n}`)].join('\n');
  }

  /** t 秒のときの点の位置。動画でなめらかに動いて見えるよう、前後の2こまの間をつなぐ */
  function sampleAt(samples, t) {
    const next = samples.findIndex(s => s.t > t);
    const a = samples[next - 1];
    const b = samples[next];
    if (!a || !b || !a.p || !b.p) return samples.reduce((x, y) => Math.abs(y.t - t) < Math.abs(x.t - t) ? y : x);
    const ratio = (t - a.t) / (b.t - a.t);
    return { t, p: a.p.map((point, i) => point.map((value, k) => value + (b.p[i][k] - value) * ratio)) };
  }

  /** 測った点を線でつないで人の形にし、重心の目安といっしょに絵の上へ描く */
  function drawPoints(ctx, data, t, w, h) {
    if (!data.samples) return;
    const f = readFrame(sampleAt(data.samples, t), w, h);
    if (!f) return;
    const size = Math.max(4, Math.max(w, h) / 160);
    const visible = name => f.at[name].v >= 0.5;

    const bones = []; // [色, 線の形]
    const bone = (color, a, b) => {
      const path = new Path2D();
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
      bones.push([color, path]);
    };
    const joined = (color, ...names) => names.slice(1).forEach((name, i) => {
      if (visible(names[i]) && visible(name)) bone(color, f.at[names[i]], f.at[name]);
    });
    if (['nose', 'earL', 'earR'].some(visible)) {
      const head = middle(f.at.earL, f.at.earR);
      const radius = 0.2 * f.trunk;
      const neck = distance(f.shoulder, head);
      if (neck > radius) bone(CENTER_COLOR, f.shoulder, between(head, f.shoulder, radius / neck));
      const circle = new Path2D();
      circle.arc(head.x, head.y, radius, 0, 2 * Math.PI);
      bones.push([CENTER_COLOR, circle]);
    }
    bone(CENTER_COLOR, f.shoulder, f.hip);
    joined(CENTER_COLOR, 'shoulderL', 'shoulderR');
    joined(CENTER_COLOR, 'hipL', 'hipR');
    Object.entries(SIDE_COLOR).forEach(([s, color]) => {
      joined(color, 'shoulder' + s, 'elbow' + s, 'wrist' + s);
      joined(color, 'hip' + s, 'knee' + s, 'ankle' + s);
    });
    ctx.lineCap = 'round';
    bones.forEach(([, path]) => { ctx.strokeStyle = '#fff'; ctx.lineWidth = size * 1.9; ctx.stroke(path); });
    bones.forEach(([color, path]) => { ctx.strokeStyle = color; ctx.lineWidth = size * 1.2; ctx.stroke(path); });

    const dot = (p, color, radius) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = radius / 3;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    };
    POINTS.forEach(([name]) => {
      if (/ear|nose/.test(name) || !visible(name)) return;
      dot(f.at[name], SIDE_COLOR[name.slice(-1)], size);
    });
    if (f.com) dot(f.com, '#facc15', size * 1.8);
  }

  // ----- 写真・動画から点の位置を読む -----
  let pose = null;
  let latest = null;
  let clock = 0;
  let queue = Promise.resolve();

  function stopIf(signal) {
    if (signal && signal.aborted) throw new DOMException('やめました', 'AbortError');
  }

  async function preparePose() {
    if (!pose) {
      if (typeof Pose === 'undefined') throw new Error('分析の部品を読み込めませんでした');
      const made = new Pose({ locateFile: file => MODEL_URL + file });
      made.setOptions({
        modelComplexity: 1, smoothLandmarks: true, enableSegmentation: false,
        minDetectionConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      made.onResults(r => { latest = r.poseLandmarks || null; });
      await made.initialize();
      pose = made;
    }
    // 前に調べたものの影響を残さない。同じ写真・動画なら、いつ調べても同じ結果にするため
    pose.reset();
    clock += 10000;
  }

  async function readPoints(canvas, t) {
    latest = null;
    await pose.send({ image: canvas }, clock + t * 1000);
    const found = latest;
    return {
      t, p: found && POINTS.map(([, i]) => [
        Number(found[i].x.toFixed(4)), Number(found[i].y.toFixed(4)), Number((found[i].visibility || 0).toFixed(2)),
      ]),
    };
  }

  function canvasFor(w, h) {
    const scale = Math.min(1, 1280 / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    return canvas;
  }

  function waitFor(target, event, ms = 15000) {
    return new Promise((resolve, reject) => {
      const done = (fn, value) => {
        clearTimeout(timer);
        target.removeEventListener(event, onEvent);
        target.removeEventListener('error', onError);
        fn(value);
      };
      const onEvent = () => done(resolve);
      const onError = () => done(reject, new Error('この動画は読み込めませんでした'));
      const timer = setTimeout(() => done(reject, new Error('動画の読み込みに時間がかかりすぎました')), ms);
      target.addEventListener(event, onEvent);
      target.addEventListener('error', onError);
    });
  }

  /**
   * 動画の長さ（秒）。録画したての動画は長さが書かれていないことがあるため、終わりまで送って調べる。
   * 混みあっていると、送り終わった知らせより長さの分かるほうが遅いことがあるので、分かるまで待つ
   */
  async function lengthOf(video) {
    const known = () => Number.isFinite(video.duration) && video.duration > 0;
    if (known()) return video.duration;
    video.currentTime = 1e7;
    for (let i = 0; i < 100 && !known(); i++) await new Promise(r => setTimeout(r, 100));
    if (!known()) throw new Error('動画の長さが分かりませんでした');
    if (video.seeking) await waitFor(video, 'seeked');
    return video.duration;
  }

  async function measurePhoto(blob, signal) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = canvasFor(img.naturalWidth, img.naturalHeight);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      stopIf(signal);
      return { version: VERSION, kind: 'image', w: canvas.width, h: canvas.height, samples: [await readPoints(canvas, 0)] };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function measureVideo(blob, signal, onProgress, hold) {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    // 画面の中に無いと、こまを取り出せない端末がある
    video.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    document.body.appendChild(video);
    try {
      const loaded = waitFor(video, 'loadeddata');
      video.src = url;
      video.load();
      await loaded;
      const duration = Number((await lengthOf(video)).toFixed(3));
      const canvas = canvasFor(video.videoWidth, video.videoHeight);
      const ctx = canvas.getContext('2d');
      const samples = [];
      const count = Math.max(1, Math.floor(duration * SAMPLES_PER_SEC));
      for (let i = 0; i < count; i++) {
        while (hold && hold()) await new Promise(r => setTimeout(r, 300));
        stopIf(signal);
        const t = i / SAMPLES_PER_SEC;
        const sought = waitFor(video, 'seeked');
        video.currentTime = Math.min(t + 0.001, duration);
        await sought;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        samples.push(await readPoints(canvas, t));
        if (onProgress) onProgress((i + 1) / count);
      }
      return { version: VERSION, kind: 'video', w: canvas.width, h: canvas.height, duration, samples };
    } finally {
      video.removeAttribute('src');
      video.load();
      video.remove();
      URL.revokeObjectURL(url);
    }
  }

  /** 点の位置を読む。一度に1つずつ調べる。hold が true を返す間（録画中など）は、進めずに待つ */
  function measure(blob, type, { signal, onProgress, hold } = {}) {
    const run = queue.then(async () => {
      stopIf(signal);
      await preparePose();
      const data = await (type === 'video' ? measureVideo(blob, signal, onProgress, hold) : measurePhoto(blob, signal));
      stopIf(signal);
      return data;
    });
    queue = run.catch(() => {});
    return run;
  }

  return { VERSION, POINTS, measure, describe, drawPoints, lengthOf };
})();

if (typeof module !== 'undefined') module.exports = Analysis;
