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
  const VERSION = 5; // 2＝かかとと足先、3＝目じりと手の点、5＝速く動く所の細かいこまを足した
  const SAMPLES_PER_SEC = 10;
  const FINE_PER_SEC = 30;    // 跳んでいる間と、速く動く所は、こまを細かく読む
  const SPORT_PER_SEC = 60;   // 法人が「スポーツ」を選んだとき
  const FINE_MOST = { [FINE_PER_SEC]: 13.3, [SPORT_PER_SEC]: 30 }; // 細かく読む長さの上限（秒。分析に時間がかかりすぎないように、速い所から順に）
  const SPORT_FROM = 45;      // これより少ないこま数の動画は、細かく読んでも同じこまが出るだけなので、ふつうに読む
  const QUICK = 1.5;          // 前後のこまを直線でつなぐと、身長の1.5%より大きくずれる所を、速い所とみなす
  const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5.1675469404/';

  // 残す点（名前と、骨格の部品での番号）。L・R は、映っている本人の左・右。
  // 前に残した記録は、この順の途中までしか無い。並べかえず、後ろに足す
  const POINTS = [
    ['nose', 0], ['earL', 7], ['earR', 8],
    ['shoulderL', 11], ['shoulderR', 12], ['elbowL', 13], ['elbowR', 14], ['wristL', 15], ['wristR', 16],
    ['hipL', 23], ['hipR', 24], ['kneeL', 25], ['kneeR', 26], ['ankleL', 27], ['ankleR', 28],
    ['heelL', 29], ['heelR', 30], ['toeL', 31], ['toeR', 32],
    ['eyeL', 3], ['eyeR', 6], ['indexL', 19], ['indexR', 20], ['pinkyL', 17], ['pinkyR', 18],
  ];
  const SIDE_NAME = { L: '左', R: '右' };
  const SIDE_COLOR = { L: '#2563eb', R: '#dc2626' };
  const CENTER_COLOR = '#0f9f6e';
  const UPRIGHT_COLOR = '#ea580c';

  const SEEN = 0.6;           // 点の確かさがこれより低いときは、角度に使わない
  const FRONT_WIDTH = 0.55;   // 肩はば÷胴の長さ。これより広ければ、正面か後ろ向き
  const SIDE_WIDTH = 0.3;     // これより狭ければ、横向き。間は、ななめ
  const LYING = 65;           // 胴がこれより倒れていたら、寝た姿勢
  // これより小さいものは、あると言わない。立体の人の模型を100通り余りの姿勢で写し、左右や前後の取りちがえが出ない所で線を引いた
  const SMALL_LEAN = 3;       // 正面から見た体幹のかたむき（°）
  const SMALL_HEAD = 5;       // 正面から見た頭のかたむき（°）
  const SMALL_GAP = 1.25;     // 左右の高さの差と、左右のずれ（身長の%。160cmの方で2cm）
  const SMALL_LEG = 1.75;     // 膝と足首の左右の高さの差（身長の%。160cmの方で3cm）
  const SMALL_TOE = 6;        // 足先の開きの左右差（身長の%）。読み方のずれが大きいので、はっきりちがう時だけ言う
  const SMALL_DEPTH = 2.5;    // 真横から見た前後のずれ（身長の%。160cmの方で4cm）
  const SMALL_MOVE = 2;       // 重心の動きが身長の2%より小さいときは、動いたと言わない
  const STANDING_LEGS = 1.35; // 腰から足首までの高さ÷胴の長さ。立つと約1.7、座ると約0.85

  // 腰の高さの変わり方を、すねの長さを1として見る（立つと約2、座ると約1）
  const STAND_RISE = 0.45;
  const SIT_RISE = 0.25;
  const MIDWAY_RISE = 0.15;
  const SETTLED = 0.08;

  // ジャンプ。足が床から離れた高さを、身長の何%かで見る
  const JUMP_MIN = 3;         // これより低いものは、読み方のずれと見分けられないので言わない
  const OFF_FLOOR = 1.5;      // これより上がっている間を、足が離れている間とみなす
  const AIR_LONGEST = 0.9;    // 床の高さを、前後この秒数の中の足の位置から決める（1m跳んでも、宙にいるのは約0.9秒）
  const FLOOR_REACH = 0.55;   // 跳ぶ直前と着いた直後の床は、この秒数の中のまん中の値
  const SAME_FLOOR = 3;       // 跳ぶ前と着いた後の床の高さの差。これより大きければ、ちがう所に着いたとみなす
  const GRAVITY = 981;        // cm/秒²
  const SAME_FALL = 0.86;     // 宙での動きが、本当の落ち方のこの割合より小さければ、端末が動いたとみなす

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
  function readPlaces(sample, w, h) {
    const at = {};
    POINTS.forEach(([name], i) => {
      const [x, y, v] = sample.p[i] || [0, 0, 0];
      at[name] = { x: x * w, y: y * h, v };
    });
    return at;
  }

  /** 両足の中で、いちばん低い所。見えていなければ null */
  function lowestFoot(at) {
    const soles = ['heelL', 'toeL', 'heelR', 'toeR'].filter(name => at[name].v >= 0.5).map(name => at[name].y);
    return soles.length ? max(soles) : null;
  }

  function readFrame(sample, w, h) {
    if (!sample.p) return null;
    const at = readPlaces(sample, w, h);
    const seen = (...names) => names.every(name => at[name].v >= SEEN);
    if (!seen('shoulderL', 'hipL') && !seen('shoulderR', 'hipR')) return null;

    const shoulder = middle(at.shoulderL, at.shoulderR);
    const hip = middle(at.hipL, at.hipR);
    const trunk = distance(shoulder, hip);
    if (trunk < 0.03 * h) return null;
    const lean = degrees(Math.atan2(shoulder.x - hip.x, hip.y - shoulder.y)); // 画面の右へ倒れると＋
    const width = distance(at.shoulderL, at.shoulderR) / trunk;

    const f = { t: sample.t, at, seen, shoulder, hip, trunk, lean, width };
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
    f.sole = lowestFoot(at);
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
  // 1行に1つ「体の所：何が、どうなっているか」。それだけ読んでも、何のことか分かる文にする
  const about = value => `約${Math.round(value)}°`;
  const seconds = value => `${value.toFixed(1)}秒`;

  /** 身長の何%かを、身長が分かればcmでも言う */
  function lengthText(percent, height) {
    return height ? `約${Math.round(percent * height / 100)}cm` : `身長の約${Math.round(percent)}%`;
  }

  /** 何回もあるとき「1回目 ◯、2回目 ◯」と並べる */
  const eachTime = texts => texts.length > 1 ? texts.map((text, i) => `${i + 1}回目 ${text}`).join('、') : texts[0];

  /** まん中の値。写っていないこまが半分より多ければ null */
  function typical(frames, names, read) {
    const usable = frames.filter(f => f.seen(...names));
    return usable.length && usable.length >= frames.length / 2 ? median(usable.map(read)) : null;
  }
  const both = (...parts) => parts.flatMap(part => [part + 'L', part + 'R']);

  /** 足もとの場所。真横からは奥の足が隠れるので、見えているほうの足だけでよい */
  function footing(f) {
    if (f.legs.length === 2) return middle(f.at.ankleL, f.at.ankleR);
    return f.view === 'side' && f.legs.length ? f.at['ankle' + f.legs[0]] : null;
  }
  const isStanding = f => !!footing(f) && (footing(f).y - f.hip.y) / f.trunk > STANDING_LEGS;

  const LEFT_RIGHT = { plus: '本人の左', minus: '本人の右' };
  const FRONT_BACK = { plus: '前', minus: '後ろ' };

  /** 基準の縦線からのずれを、上から順に1つの文にする。places は [名前, ずれ（身長の%）] */
  function lineUpRow(base, places, small, { plus, minus }, height, end) {
    const off = places.map(([name, gap]) => [name, Math.abs(gap) < small ? '' : `${gap > 0 ? plus : minus}へ ${lengthText(Math.abs(gap), height)}`]);
    if (off.every(([, text]) => !text)) return ['ならび', `${off.map(([name]) => name).join('・')}は、どれも${base}の ほぼ真上${end}`];
    return ['ならび', `${base}の真上から見て、${off.map(([name, text]) => `${name}は ${text || 'ほぼ真上'}`).join('、')}${end}`];
  }

  // ----- 正面・後ろから：左右の差 -----

  /** 左右の点を結んだ線のかたむき。本人の左が低いと＋ */
  function tilt(f, part) {
    const left = f.at[part + 'L'];
    const right = f.at[part + 'R'];
    return degrees(Math.atan2(left.y - right.y, Math.abs(left.x - right.x)));
  }

  /** 左右の高さの差（身長の%）。本人の左が低いと＋ */
  const drop = (f, part) => (f.at[part + 'L'].y - f.at[part + 'R'].y) / f.bodyPx * 100;
  const sideLean = f => f.lean * f.leftward; // 本人の左へ倒れると＋

  /** ひざが、股関節と足首を結ぶ線から外へどれだけ出ているか（身長の%） */
  function kneeOut(f, side) {
    const [hip, knee, ankle] = ['hip', 'knee', 'ankle'].map(part => f.at[part + side]);
    const onLine = between(hip, ankle, (knee.y - hip.y) / (ankle.y - hip.y));
    return (knee.x - onLine.x) * f.leftward * (side === 'L' ? 1 : -1) / f.bodyPx * 100;
  }

  /** 頭から足へ、左右の差を並べる。写真は1こま、動画は動画の中のまん中の値。still … 両足が床に着いたまま、立ち座りもしていない。planted … 両足が床に着いたまま */
  function frontRows(frames, height, isVideo, still, planted) {
    const [is, being] = isVideo ? ['でした', 'いました'] : ['です', 'います'];
    const rows = [];
    const gapRow = (label, part, small, even, uneven, withAngle) => {
      const gap = typical(frames, both(part), f => drop(f, part));
      if (gap === null) return;
      const [low, high] = gap > 0 ? ['左', '右'] : ['右', '左'];
      const angle = withAngle ? `（かたむき ${about(Math.abs(typical(frames, both(part), f => tilt(f, part))))}）` : '';
      rows.push([label, Math.abs(gap) < small ? `${even}、ほぼ同じ高さ${is}`
        : `${uneven(low, high)} ${lengthText(Math.abs(gap), height)} 低くなって${being}${angle}`]);
    };

    const head = typical(frames, both('ear'), f => tilt(f, 'ear'));
    if (head !== null) {
      rows.push(['頭部', Math.abs(head) < SMALL_HEAD ? `左右の耳は、ほぼ同じ高さ${is}`
        : `頭が、本人の${head > 0 ? '左' : '右'}へ ${about(Math.abs(head))} かたむいて${being}`]);
    }
    gapRow('肩', 'shoulder', SMALL_GAP, '左右の肩は', (low, high) => `${low}の肩が、${high}の肩より`, true);
    const lean = median(frames.map(sideLean));
    if (!isVideo) {
      rows.push(['体幹', Math.abs(lean) < SMALL_LEAN ? '体幹は、左右にほぼまっすぐです'
        : `体幹が、本人の${lean > 0 ? '左' : '右'}へ ${about(Math.abs(lean))} かたむいています`]);
    } else {
      // 体を前へ折ると、前へのかたむきが左右のかたむきに見える。動き回る動画では、立っているこまだけを使う
      const usual = median(frames.map(f => f.width));
      const straight = frames.filter(f => f.width <= 1.25 * usual && (planted || isStanding(f)));
      const leans = steady(straight.map(sideLean));
      const parts = [['左', max(leans)], ['右', -min(leans)]].filter(([, size]) => size >= SMALL_LEAN).map(([side, size]) => `本人の${side}へ 最大で${about(size)}`);
      if (straight.length >= frames.length / 2) rows.push(['体幹', parts.length ? `体幹が、${parts.join('、')} かたむきました` : '体幹は、左右にほぼまっすぐのままでした']);
    }
    gapRow('骨盤', 'hip', SMALL_GAP, '骨盤の左右は', (low, high) => `骨盤の${low}側が、${high}側より`, true);
    if (!still) return rows; // 足が動いている間は、ひざから下の左右の差に意味がない

    gapRow('膝', 'knee', SMALL_LEG, '左右の膝は', (low, high) => `${low}の膝が、${high}の膝より`);
    const upright = frames.filter(isStanding);
    const standing = upright.length >= 0.9 * frames.length;
    if (standing) {
      ['L', 'R'].forEach(side => {
        const out = typical(upright, both('hip', 'knee', 'ankle'), f => kneeOut(f, side));
        if (out === null || Math.abs(out) < SMALL_GAP) return;
        rows.push(['膝', `${SIDE_NAME[side]}の膝が、股関節と足首を結ぶ線より ${out > 0 ? '外' : '内'}へ ${lengthText(Math.abs(out), height)} 出て${being}`]);
      });
    }
    gapRow('足関節', 'ankle', SMALL_LEG, '左右の足首は', (low, high) => `${low}の足首が、${high}の足首より`);
    const toeOut = typical(frames, both('heel', 'toe'), f => ((f.at.toeL.x - f.at.heelL.x) + (f.at.toeR.x - f.at.heelR.x)) * f.leftward / f.bodyPx * 100);
    if (toeOut !== null && Math.abs(toeOut) >= SMALL_TOE) {
      const [wide, other] = toeOut > 0 ? ['左', '右'] : ['右', '左'];
      rows.push(['足部', `${wide}の足先が、${other}の足先より 外へ開いて${being}`]);
    }
    if (standing) {
      const across = pick => median(upright.map(f => (pick(f).x - middle(f.at.ankleL, f.at.ankleR).x) * f.leftward / f.bodyPx * 100));
      rows.push(lineUpRow('両足のまん中', [
        ['頭', across(f => middle(f.at.earL, f.at.earR))], ['肩', across(f => f.shoulder)], ['骨盤', across(f => f.hip)],
      ], SMALL_GAP, LEFT_RIGHT, height, is));
    }
    return rows;
  }

  // ----- 真横から：前後のかたむきと、関節の角度（カメラに近い側） -----

  /** a から下の b への線が、真下からどれだけ前へ振れているか（°） */
  const swing = (f, a, b) => degrees(Math.atan2((b.x - a.x) * f.forward, b.y - a.y));
  const turned = angle => ((angle + 540) % 360) - 180;
  const near = (f, part) => f.at[part + f.near];
  const limb = (f, from, to) => swing(f, near(f, from), near(f, to));
  const hand = f => middle(near(f, 'index'), near(f, 'pinky'));
  const flat = angle => `約${Math.round(angle / 5) * 5}°`; // 関節の角度は、計り方の決まりに合わせて5°きざみ

  function facePitch(f) {
    const ear = near(f, 'ear');
    const front = middle(near(f, 'eye'), f.at.nose); // 目じりと鼻先のまん中。まっすぐ前を見ると、耳とほぼ同じ高さになる
    return degrees(Math.atan2(ear.y - front.y, (front.x - ear.x) * f.forward));
  }

  /**
   * 真横から見る所。read は前・曲げる・背屈が＋。
   * small … これより小さければ「ほぼ○○」と言う（°）
   * rough … 数字のずれが大きい所。角度は言わず、向きだけを言う
   * plus・minus … [向き, 動き, 関節の動きの名前]。文は「前へ 約10° 上がって＋います＋（屈曲）」
   */
  const SIDE_PARTS = [
    { label: '頭部', name: () => '顔', parts: ['ear', 'eye'], small: 20, rough: true, still: 'ほぼまっすぐ前向き',
      read: facePitch, plus: ['上へ', '向いて', ''], minus: ['下へ', '向いて', ''] },
    { label: '頸部', name: () => '首（肩から耳まで）', parts: ['shoulder', 'ear'], small: 10, still: 'ほぼまっすぐ',
      read: f => -limb(f, 'ear', 'shoulder'), plus: ['前へ', 'かたむいて', ''], minus: ['後ろへ', 'かたむいて', ''] },
    { label: '体幹', name: () => '体幹（胸と腰）', parts: ['shoulder', 'hip'], small: 10, still: 'ほぼまっすぐ',
      read: f => -limb(f, 'shoulder', 'hip'), plus: ['前へ', 'かたむいて', ''], minus: ['後ろへ', 'かたむいて', ''] },
    { label: '肩関節', name: side => `${side}腕`, parts: ['hip', 'shoulder', 'elbow'], small: 10, still: 'ほぼ体幹にそった形',
      read: f => turned(limb(f, 'shoulder', 'elbow') - limb(f, 'shoulder', 'hip')), plus: ['前へ', '上がって', '（屈曲）'], minus: ['後ろへ', '引いて', '（伸展）'] },
    { label: '肘関節', name: side => `${side}ひじ`, parts: ['shoulder', 'elbow', 'wrist'], small: 15, still: 'ほぼまっすぐ',
      read: f => turned(limb(f, 'elbow', 'wrist') - limb(f, 'shoulder', 'elbow')), plus: ['', '曲がって', '（屈曲）'], minus: ['後ろへ', '反って', '（伸展）'] },
    { label: '手関節', name: side => `${side}手首`, parts: ['elbow', 'wrist', 'index', 'pinky'], small: 20, rough: true, still: 'ほぼまっすぐ',
      read: f => turned(swing(f, near(f, 'wrist'), hand(f)) - limb(f, 'elbow', 'wrist')), plus: ['前へ', '曲がって', ''], minus: ['後ろへ', '曲がって', ''] },
    { label: '股関節', name: side => `${side}の股関節`, parts: ['shoulder', 'hip', 'knee'], small: 12, still: 'ほぼまっすぐ',
      read: f => turned(limb(f, 'hip', 'knee') - limb(f, 'shoulder', 'hip')), plus: ['', '曲がって', '（屈曲）'], minus: ['後ろへ', '伸びて', '（伸展）'] },
    { label: '膝関節', name: side => `${side}ひざ`, parts: ['hip', 'knee', 'ankle'], small: 10, still: 'ほぼまっすぐ',
      read: f => turned(limb(f, 'hip', 'knee') - limb(f, 'knee', 'ankle')), plus: ['', '曲がって', '（屈曲）'], minus: ['後ろへ', '反って', '（伸展）'] },
    // 足の裏の線は読み方のずれが大きいので、すねのかたむきで言う。足の裏が床に着いていれば、背屈・底屈と同じ角度になる
    { label: '足関節', name: side => `${side}のすね`, parts: ['knee', 'ankle'], small: 10, still: 'ほぼまっすぐ',
      read: f => -limb(f, 'knee', 'ankle'), plus: ['前へ', 'かたむいて', '（足の裏が床なら背屈）'], minus: ['後ろへ', 'かたむいて', '（足の裏が床なら底屈）'] },
  ];

  /** 頭から足へ、前後と曲がりを並べる。frames は、体の同じ側が手前に写っているこま */
  function sideRows(frames, height, isVideo) {
    const side = frames[0].near;
    const rows = [];
    let still = true; // 脚を動かさずに立っているか
    SIDE_PARTS.forEach(({ label, name, parts, read, small, rough, still: calm, plus, minus }) => {
      const names = parts.map(part => part + side);
      const usable = frames.filter(f => f.seen(...names));
      if (!usable.length || usable.length < Math.min(3, frames.length) || usable.length < frames.length / 2) return;
      const who = name(SIDE_NAME[side]);
      const short = angle => Math.abs(angle) < small ? calm : `${(angle > 0 ? plus : minus)[0]} ${rough ? '' : flat(Math.abs(angle))}`.trim();
      if (!isVideo) {
        const angle = read(usable[0]);
        const [, verb, motion] = angle > 0 ? plus : minus;
        rows.push([label, Math.abs(angle) < small ? `${who}は、${calm}です` : `${who}が、${short(angle)} ${verb}います${motion}`]);
        return;
      }
      const angles = steady(usable.map(read));
      const [low, high] = [min(angles), max(angles)];
      const [from, to] = [short(low), short(high)];
      if (/股|膝|足/.test(label) && high - low >= 10) still = false;
      const usual = median(angles);
      const held = Math.abs(usual) < small ? `${calm}の` : `${short(usual)} ${(usual > 0 ? plus : minus)[1].replace(/て$/, 'た')}`;
      const leftCalm = [[low <= -small, minus], [high >= small, plus]].filter(([yes]) => yes).map(([, [way, verb]]) => `${way} ${verb.replace(/て$/, 'た')}時`);
      rows.push([label, high - low < 10 || from === to ? `${who}は、${held}まま、ほとんど動きませんでした`
        : rough ? `${who}が、${leftCalm.join('と、')}がありました`
        : `${who}は、${from} から ${to} までの間で動きました`]);
    });
    const upright = frames.filter(isStanding);
    if (still && upright.length >= 0.9 * frames.length) {
      const ahead = part => typical(upright, [part + side, 'ankle' + side], f => (near(f, part).x - near(f, 'ankle').x) * f.forward / f.bodyPx * 100);
      const places = [['耳', 'ear'], ['肩', 'shoulder'], ['大転子', 'hip'], ['膝', 'knee']].map(([name, part]) => [name, ahead(part)]).filter(([, gap]) => gap !== null);
      if (places.length) rows.push(lineUpRow(`${SIDE_NAME[side]}のくるぶし`, places, SMALL_DEPTH, FRONT_BACK, height, isVideo ? 'でした' : 'です'));
    }
    return rows;
  }

  const VIEW_TEXT = {
    front: '体が正面（前額面）から写っています',
    back: '体が後ろ（前額面）から写っています',
    side: '体が真横（矢状面）から写っています',
    diagonal: '体がななめから写っています',
    lying: '体が寝た姿勢で写っています',
  };
  const NO_FACING = '顔の向きが読めず、どちらが前か分からないので、前後の数字は出していません。';

  function describePhoto(f, height) {
    const rows = [['写り方', VIEW_TEXT[f.view === 'front' && f.back ? 'back' : f.view]]];
    const notes = [];
    if (f.view === 'front') rows.push(...frontRows([f], height, false, true));
    if (f.view === 'side') {
      if (f.near) rows.push(...sideRows([f], height, false)); else notes.push(NO_FACING);
    }
    // 重心の位置は、立っていて両足が見えるときだけ言える
    const direction = f.view === 'front' ? f.leftward : f.view === 'side' ? f.forward : 0;
    if (direction && f.com && isStanding(f)) {
      const percent = (f.com.x - footing(f).x) * direction / f.bodyPx * 100;
      const [base, { plus, minus }] = f.view === 'front' ? ['両足のまん中', LEFT_RIGHT] : ['くるぶし', FRONT_BACK];
      rows.push(['重心', Math.abs(percent) < SMALL_MOVE
        ? `体の重心は、${base}の ほぼ真上にあります（目安）`
        : `体の重心が、${base}より ${percent > 0 ? plus : minus}へ ${lengthText(Math.abs(percent), height)} ずれています（目安）`]);
    }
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
        feet: f.legs.map(s => [s, f.at['ankle' + s]]),
        body: f.bodyPx,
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
      // いすから立つ間は、どちらの足も床に着いたままで、0.3秒より速くは立てない。そうでなければ、走った・跳んだなど、ほかの動き
      const rising = points.slice(start, stood + 1);
      const planted = points[stood].feet.every(([side, place]) => rising.filter(p =>
        p.feet.some(([s, foot]) => s === side && distance(foot, place) > 0.15 * p.body)).length <= 1); // 1こまだけの読みちがいは、見のがす
      const sure = planted && points[stood].t - points[start].t > 0.25;
      return { start: points[start].t, stood: points[stood].t, sat: sat === null ? null : points[sat].t, sure };
    });
    return { stands, midway: !standing && up[up.length - 1] - seat > MIDWAY_RISE };
  }

  /** 時刻と場所の点に放物線を当てて、落ちる速さの増え方（重力）を出す。点は [時刻, 下向きの場所] */
  function fallRate(points) {
    const center = points.reduce((sum, [t]) => sum + t, 0) / points.length;
    const total = pick => points.reduce((sum, [t, y]) => sum + pick(t - center, y), 0);
    const square = total(x => x * x);
    const tilt = total(x => x ** 3) / square;
    const bend = x => x * x - tilt * x - square / points.length;
    return 2 * total((x, y) => y * bend(x)) / total(x => bend(x) ** 2);
  }

  /**
   * ジャンプを探す。両足のいちばん低い所が、跳ぶ前と着いた後の床の高さから、どれだけ上がったかを見る。
   * 片足だけ上げた・台に上がった・歩いて遠ざかった・着いた後によろけた、とは区別する。
   * 宙では体を折って胴が短く映ることがあるので、足と腰の高さだけを、すべてのこまで追う。
   * percent … 高さ（身長の%）。確かに言えないときは null で、why にその理由
   */
  function findJumps(samples, frames, w, h, height) {
    const points = samples.map(s => {
      const at = s.p && readPlaces(s, w, h);
      const sole = at ? lowestFoot(at) : null;
      return sole === null ? { t: s.t, sole } : { t: s.t, sole, hip: middle(at.hipL, at.hipR).y };
    });
    const read = points.filter(p => p.sole !== null);
    const standing = frames.filter(f => f.sole !== null && isStanding(f));
    if (!standing.length) return [];

    const rise = read.map(p => { // 画素
      const before = max(read.filter(q => q.t <= p.t && q.t >= p.t - AIR_LONGEST).map(q => q.sole));
      const after = max(read.filter(q => q.t >= p.t && q.t <= p.t + AIR_LONGEST).map(q => q.sole));
      return Math.min(before, after) - p.sole;
    });

    const jumps = [];
    for (let i = 0; i < read.length; i++) {
      // 体の大きさと、立っている時の腰の高さは、跳ぶ前の立ち姿から決める
      const upright = standing.filter(f => f.t <= read[i].t && f.t >= read[i].t - 3);
      const base = upright.length ? upright : standing;
      const body = median(base.map(f => f.bodyPx));
      const stance = median(base.map(f => f.sole - f.hip.y));
      const off = n => rise[n] / body * 100 > OFF_FLOOR;
      if (!off(i)) continue;
      const first = i;
      while (i + 1 < read.length && off(i + 1)) i++;
      const air = read.slice(first, i + 1);
      const from = read[first - 1];
      const to = read[i + 1];
      if (!from || !to || to.t - from.t > AIR_LONGEST + 0.3) continue;

      const floorBefore = median(read.slice(0, first).filter((p, n) => !off(n) && p.t >= from.t - FLOOR_REACH).map(p => p.sole));
      const floorAfter = median(read.slice(i + 1).filter((p, n) => !off(i + 1 + n) && p.t <= to.t + FLOOR_REACH).map(p => p.sole));
      const floorAt = t => floorBefore + (floorAfter - floorBefore) * (t - from.t) / (to.t - from.t);
      const lift = p => (floorAt(p.t) - p.sole) / body * 100;
      const top = air.reduce((a, b) => lift(b) > lift(a) ? b : a);
      const percent = lift(top);
      if (percent < JUMP_MIN) continue;

      // 床をける時は、脚が伸びている。しゃがんだまま・手をついたままの動きは、ジャンプではない
      if (max([from, air[0]].map(p => p.sole - p.hip)) < 0.75 * stance) continue;
      // 足だけを引き上げたのなら、腰は上がらない
      const hipRise = max(air.map(p => floorAt(p.t) - stance - p.hip)) / body * 100;
      if (hipRise < 0.4 * percent) continue;
      // 宙にいた秒数からも、高さが分かる（落ちる速さは、だれでも同じ）
      const byTime = seconds => GRAVITY * seconds ** 2 / 8 / (height || 160) * 100;
      const least = byTime(air[air.length - 1].t - air[0].t);
      const most = byTime(to.t - from.t);
      // 着いた時は足の点が細かくゆれるので、床から少し上（level）を通りすぎた時刻で計る
      const level = Math.min(4, percent / 2);
      const track = [from, ...air, to];
      const highest = track.indexOf(top);
      const crossing = (low, high) => low.t + (high.t - low.t) * Math.min(1, Math.max(0, (level - lift(low)) / (lift(high) - lift(low) || 1)));
      let up = highest;
      while (up > 0 && lift(track[up - 1]) > level) up--;
      let down = highest;
      while (down < track.length - 1 && lift(track[down + 1]) > level) down++;
      const start = up ? crossing(track[up - 1], track[up]) : from.t;
      const end = down < track.length - 1 ? crossing(track[down + 1], track[down]) : to.t;
      const expected = level + byTime(end - start);
      const moved = Math.abs(floorAfter - floorBefore) / body * 100 > SAME_FLOOR;
      // 足の高さが足りないのは、撮る人が端末を上へ動かしたとき。腰が上がりすぎるのは、体の大きさを読みちがえたとき
      const offTime = percent < expected - Math.max(2.5, 0.15 * expected) || hipRise > (1.2 * most + 6) * (height ? 1 : 1.4);
      // 撮る人が端末を動かすと、足の高さも、腰の落ち方も、本当より小さく見える。片方だけでは決められないので、合わせて見る
      const flight = air.filter(p => p.t > start + 0.03 && p.t < end - 0.03).map(p => [p.t, p.hip / body * height]);
      const followed = !!height && percent > 2 * JUMP_MIN && flight.length >= 5
        && (percent / expected + fallRate(flight) / GRAVITY) / 2 < SAME_FALL;
      if (!moved && (least > 2 * hipRise + 3 || hipRise > 2 * most + 6)) continue;
      if ((moved || offTime) && percent < 2 * JUMP_MIN) continue; // 低くて話も合わないのは、腕を振った時のゆれなど

      let why = null;
      const lost = points.some(p => p.sole === null && p.t > from.t && p.t < to.t);
      const wave = air.some((p, n) => n && (p.t <= top.t ? lift(air[n - 1]) - lift(p) : lift(p) - lift(air[n - 1])) > 4);
      if (moved) why = '着いた所が、跳んだ所とちがうため';
      else if (lost || wave) why = '跳んでいる間の足を、はっきり読めなかったため';
      else if (offTime || followed) why = '宙にいた時間から計算した高さと合わないため';
      jumps.push({ from: from.t, to: to.t, top: top.t, floorAt, percent: why ? null : percent, why });
    }
    return jumps;
  }

  function jumpRows(jumps, height) {
    if (!jumps.length) return [];
    const rows = [['ジャンプ', `${jumps.length}回、跳びました`]];
    const known = jumps.filter(j => !j.why);
    if (known.length) {
      const heights = jumps.map(j => j.why ? '出していません' : lengthText(j.percent, height));
      const places = jumps.map((j, i) => j.why ? heights[i] : `${heights[i]}（${seconds(j.top)}の所）`);
      rows.push(['ジャンプ', jumps.length === 1
        ? `足の裏が、床から ${heights[0]} の高さまで上がりました（いちばん高いのは、動画の ${seconds(jumps[0].top)}の所）`
        : `足の裏が、床から上がった高さは、${eachTime(places)} でした`]);
    }
    [...new Set(jumps.map(j => j.why).filter(Boolean))].forEach(why => rows.push(['ジャンプ', known.length
      ? `高さを出していない回があるのは、${why}です` : `高さは、出していません。${why}です`]));
    return rows;
  }

  function jumpNotes(jumps) {
    if (!jumps.length) return [];
    return jumps.some(j => !j.why)
      ? ['ジャンプの高さは、床に着いていた時の足の裏から、いちばん高く上がった時の足の裏（低いほうの足）までです。ひざを曲げて足を引き上げた分も入ります。']
      : ['ジャンプの高さは、端末を動かさずに撮り、その場で真上に跳んで、同じ所に両足で着くと出せます。'];
  }

  /** 立ち座り。数がまちがっているかもしれないときは、何も言わない */
  function standRows(frames, jumps) {
    const counted = countStands(frames);
    // 跳ぶ前と着いた後の、かがんで伸びる動きは、立ち上がりに入れない
    const stands = counted.stands.filter(s => !jumps.some(j => s.start < j.to + 1 && s.stood > j.from - 0.5));
    const midway = counted.midway && !jumps.length;
    if (!stands.length || !stands.every(s => s.sure)) return [];
    const rows = [['立ち座り', `${stands.length}回、立ち上がりました${midway ? '。このほか、途中まで上がった所で終わっています' : ''}`]];
    const last = stands[stands.length - 1];
    if (stands.length > 1 && last.sat !== null) {
      rows.push(['立ち座り', `腰が上がり始めてから最後に座るまで、${seconds(last.sat - stands[0].start)} かかりました`]);
    }
    if (stands.length === 1) rows.push(['立ち座り', `腰が上がり始めてから立ちきるまで、${seconds(last.stood - last.start)} かかりました`]);
    const whole = stands.filter(s => s.sat !== null).map(s => seconds(s.sat - s.start));
    if (whole.length) rows.push(['立ち座り', `立って座るまでの時間は、${eachTime(whole)} でした`]);
    return rows;
  }

  /**
   * 床に着いたままの足を探す。カメラが動いても、足どうしの差は変わらないことを使う。
   * still … 両足とも着いたまま。at … 基準にする足の場所（歩いているときなど、無ければ null）
   */
  function groundedFeet(frames) {
    const usable = frames.filter(f => f.com && f.legs.length === 2);
    if (usable.length < SAMPLES_PER_SEC) return { usable, still: false, at: null };
    const body = steady(usable.map(f => f.bodyPx), 5);
    const spread = values => { const s = steady(values); return max(s) - min(s); };
    const gapX = usable.map((f, i) => (f.at.ankleL.x - f.at.ankleR.x) / body[i] * 100);
    const gapY = usable.map((f, i) => (f.at.ankleL.y - f.at.ankleR.y) / body[i] * 100);
    const still = spread(gapX) < 6 && spread(gapY) < 6;
    let at = null;
    if (still) at = f => middle(f.at.ankleL, f.at.ankleR);
    else if (min(steady(gapY)) > 3) at = f => f.at.ankleL;   // ずっと左足だけが下＝左足で立っている
    else if (max(steady(gapY)) < -3) at = f => f.at.ankleR;
    return { usable, body, spread, still, at };
  }

  /** 重心の動き */
  function moveRows({ usable, body, spread, at }, height, jumped) {
    if (!body) return [];
    const row = (way, percent) => ['重心', percent < SMALL_MOVE
      ? `体の重心は、${way}にほとんど動きませんでした（目安）`
      : `体の重心が、${way}に ${lengthText(percent, height)} の幅で動きました（目安）`];
    const rows = [];
    if (at) rows.push(row(usable[0].view === 'front' ? '左右' : '前後', spread(usable.map((f, i) => (f.com.x - at(f).x) / body[i] * 100))));
    if (jumped) return rows; // 足を基準にした上下の動きは、跳んだ高さとまちがえやすい
    if (!at && usable.filter(isStanding).length < 0.9 * usable.length) return rows; // しゃがむ・手をつくなどの動きでは、体の大きさが正しく分からない
    const ground = f => at ? at(f).y : Math.max(f.at.ankleL.y, f.at.ankleR.y);
    rows.push(row('上下', spread(usable.map((f, i) => (ground(f) - f.com.y) / body[i] * 100))));
    return rows;
  }

  /** moved … 跳んだり立ち座りをしたりしている。立ち姿のならびは言わない */
  function viewRows(view, frames, height, jumped, moved) {
    const feet = groundedFeet(frames);
    const rows = [];
    if (view === 'front') {
      rows.push(...frontRows(frames, height, true, feet.still && !moved, feet.still));
    } else {
      ['L', 'R'].forEach(side => {
        const facing = frames.filter(f => f.near === side);
        if (facing.length >= 3 && facing.length >= frames.length * 0.2) rows.push(...sideRows(facing, height, true));
      });
    }
    return rows.concat(moveRows(feet, height, jumped));
  }

  /** ほとんどずっと同じ向きなら、写り方として1行。向きが変わったら、その間だけのことだと分かる見出しにする */
  function viewTitle(view, frames, all) {
    const back = frames.filter(f => f.back).length / frames.length;
    if (frames.length >= 0.9 * all.length) return ['写り方', VIEW_TEXT[view === 'front' && back > 0.5 ? 'back' : view]];
    const from = view === 'side' ? '真横' : back > 0.9 ? '後ろ' : back < 0.1 ? '正面' : '正面と後ろ';
    return [`${from}から写っていた 約${seconds(frames.length / SAMPLES_PER_SEC)}の間`];
  }

  /** 0.1秒ごとのこまに、細かく読んだこまを足して、時間の順に並べる。同じ時刻のものは、細かく読んだほうを使う */
  function withFine(data, inside) {
    if (!data.fine || !inside.length) return inside;
    const [from, to] = [inside[0].t, inside[inside.length - 1].t];
    const fine = data.fine.filter(s => s.t >= from && s.t <= to);
    return inside.filter(s => !fine.some(f => Math.abs(f.t - s.t) < 0.01)).concat(fine).sort((a, b) => a.t - b.t);
  }

  function describeVideo(data, range, height) {
    const [from, to] = range || [0, data.duration];
    const rows = range ? [['計った所', `動画の ${seconds(from)}の所から ${seconds(to)}の所まで、${seconds(to - from)}間です`]] : [];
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
    const jumps = findJumps(withFine(data, inside), frames, data.w, data.h, height);
    notes.push(...jumpNotes(jumps));
    const did = [...jumpRows(jumps, height), ...standRows(frames, jumps)];
    rows.unshift(...did); // 何をしたかを、いちばん上に

    const shown = ['front', 'side']
      .map(view => ({ view, frames: frames.filter(f => f.view === view) }))
      .filter(g => g.frames.length >= SAMPLES_PER_SEC && g.frames.length >= frames.length * 0.2);
    shown.forEach(g => {
      rows.push(viewTitle(g.view, g.frames, frames), ...viewRows(g.view, g.frames, height, jumps.length > 0, did.length > 0));
      if (g.view === 'side' && g.frames.filter(f => f.near).length < g.frames.length * 0.2) notes.push(NO_FACING);
    });
    if (!shown.length) notes.push('正面や真横を向いている時間が短いので、角度は出していません。');
    return { rows, notes };
  }

  /**
   * 点の位置から文を作る。1行に1つ「体の所：文」。向きが変わる動画では、【 】の見出しで分ける。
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
    const lines = result.rows.map(([label, value]) => value ? `${label}：${value}` : `【${label}】`);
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

  /** 立っているとき、「ならび」の基準にする足もとの真上の線を引く */
  function drawUpright(ctx, f, size) {
    if (!isStanding(f) || !(f.view === 'front' || f.near)) return;
    const foot = f.view === 'front' ? middle(f.at.ankleL, f.at.ankleR) : near(f, 'ankle');
    const top = Math.min(f.at.earL.y, f.at.earR.y) - 0.45 * f.trunk;
    ctx.save();
    ctx.setLineDash([size * 3, size * 2.2]);
    [['#fff', 1.3], [UPRIGHT_COLOR, 0.8]].forEach(([color, width]) => {
      ctx.beginPath();
      ctx.moveTo(foot.x, foot.y);
      ctx.lineTo(foot.x, top);
      ctx.strokeStyle = color;
      ctx.lineWidth = size * width;
      ctx.stroke();
    });
    ctx.restore();
  }

  /** 動画のすべてのこまと、見つけたジャンプ。描くたびに計算し直さないよう、覚えておく */
  const seenJumps = new WeakMap();
  function jumpsIn(data, height) {
    const known = seenJumps.get(data);
    if (known && known.height === height) return known;
    const all = withFine(data, data.samples);
    const frames = data.samples.map(s => readFrame(s, data.w, data.h)).filter(Boolean);
    const found = { height, all, jumps: data.kind === 'video' ? findJumps(all, frames, data.w, data.h, height) : [] };
    seenJumps.set(data, found);
    return found;
  }

  /** 高さを出したジャンプで、宙にいる間、床の高さの線と、そこから足の裏までの矢印を引く */
  function drawJump(ctx, data, { all, jumps }, t, w, h, size) {
    const jump = jumps.find(j => t > j.from && t < j.to);
    const now = sampleAt(all, t);
    if (!jump || jump.why || !now.p) return;
    const at = readPlaces(now, w, h);
    const sole = lowestFoot(at);
    const floor = jump.floorAt(t) / data.h * h;
    if (sole === null || floor - sole < size * 2) return;
    const x = middle(at.ankleL, at.ankleR).x;
    const path = new Path2D();
    path.moveTo(x - w * 0.2, floor); path.lineTo(x + w * 0.2, floor); // 床
    path.moveTo(x - w * 0.06, sole); path.lineTo(x + w * 0.06, sole); // 足の裏
    path.moveTo(x, floor); path.lineTo(x, sole);
    [['#fff', 1.7], [UPRIGHT_COLOR, 1]].forEach(([color, width]) => { ctx.strokeStyle = color; ctx.lineWidth = size * width; ctx.stroke(path); });
  }

  /** 測った点を線でつないで人の形にし、重心の目安といっしょに絵の上へ描く */
  function drawPoints(ctx, data, t, w, h, height = null) {
    if (!data.samples) return;
    const found = jumpsIn(data, height);
    const f = readFrame(sampleAt(found.all, t), w, h);
    if (!f) return;
    const size = Math.max(4, Math.max(w, h) / 160);
    drawJump(ctx, data, found, t, w, h, size);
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
      if (['wrist', 'index', 'pinky'].every(part => visible(part + s))) bone(color, f.at['wrist' + s], middle(f.at['index' + s], f.at['pinky' + s]));
      joined(color, 'hip' + s, 'knee' + s, 'ankle' + s, 'heel' + s, 'toe' + s);
    });
    drawUpright(ctx, f, size);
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
      if (/ear|nose|eye|index|pinky/.test(name) || !visible(name)) return;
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
    startOver();
  }

  /** 前に調べたものの影響を残さない。同じ写真・動画なら、いつ調べても同じ結果にするため */
  function startOver() {
    pose.reset();
    clock += 100000;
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

  /** となりのこまとの間で、体のどこかが速く動いた度合い（直線でつないだときのずれ。身長の%） */
  function quickness(before, now, after) {
    if (!before || !now || !after) return 0;
    const parts = both('shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle').filter(name => now.at[name].v >= 0.5);
    const gap = axis => name => after.at[name][axis] - 2 * now.at[name][axis] + before.at[name][axis];
    return max(parts.map(name => Math.hypot(gap('x')(name), gap('y')(name)))) / 8 / now.usual * 100;
  }

  /** 跳んだ所と、速く動く所だけ、こまを細かく読み直す。線が体に合い、いつ床を離れて着いたかも、はっきりする */
  async function measureQuick(samples, { width, height }, perSec, read, onProgress) {
    const frames = samples.map(s => readFrame(s, width, height));
    const seen = frames.filter(Boolean);
    if (!seen.length) return [];
    const usual = median(seen.map(f => f.bodyPx));
    seen.forEach(f => { f.usual = usual; });

    const wanted = new Map(); // 何番目のこまの後か → 急ぐ度合い
    const want = (n, value) => { if (n >= 0 && n < samples.length - 1) wanted.set(n, Math.max(value, wanted.get(n) || 0)); };
    frames.forEach((f, n) => {
      const value = quickness(frames[n - 1], f, frames[n + 1]);
      if (value > QUICK) { want(n - 1, value); want(n, value); }
    });
    findJumps(samples, seen, width, height, null).forEach(jump => samples.forEach((s, n) => {
      if (s.t > jump.from - 0.3 && s.t < jump.to + 0.1) want(n, Infinity);
    }));

    const step = perSec / SAMPLES_PER_SEC;
    const chosen = [...wanted].sort((a, b) => b[1] - a[1]).slice(0, Math.round(FINE_MOST[perSec] * SAMPLES_PER_SEC)).map(([n]) => n).sort((a, b) => a - b);
    const fine = [];
    for (const [i, n] of chosen.entries()) {
      const joined = chosen[i - 1] === n - 1;
      if (!joined) startOver();
      for (let k = joined ? 1 : 0; k <= step; k++) fine.push(await read(Number(((n * step + k) / perSec).toFixed(3))));
      onProgress((i + 1) / chosen.length);
    }
    return fine;
  }

  /** 動画が1秒に何こまで撮れているか。少しだけゆっくり再生して、こまの間隔から計る。分からなければ null */
  async function framesPerSec(video) {
    if (!video.requestVideoFrameCallback) return null;
    const seen = [];
    let watch = 0;
    const onFrame = (_, info) => { seen.push(info); watch = video.requestVideoFrameCallback(onFrame); };
    watch = video.requestVideoFrameCallback(onFrame);
    video.playbackRate = 0.5;
    try {
      const started = performance.now();
      video.play().catch(() => {}); // 画面が隠れていると、始まりも失敗もしないことがある
      while (seen.length < 40 && !video.ended && performance.now() - started < 2000) await new Promise(r => setTimeout(r, 50));
    } finally {
      video.pause();
      video.playbackRate = 1;
      video.cancelVideoFrameCallback(watch);
    }
    const gaps = seen.slice(1).map((info, i) => (info.mediaTime - seen[i].mediaTime) / Math.max(1, info.presentedFrames - seen[i].presentedFrames))
      .filter(gap => gap > 0.001).sort((a, b) => a - b);
    if (gaps.length < 5) return null;
    // 端末が遅いと、こまが飛んで間が広く見える。せまいほうの間隔をもとに、飛んだ所を除いて平均する
    const steadyGaps = gaps.filter(gap => gap < gaps[Math.floor(gaps.length / 4)] * 1.5);
    return Math.round(steadyGaps.length / steadyGaps.reduce((sum, gap) => sum + gap, 0));
  }

  async function measureVideo(blob, sport, signal, onProgress, hold) {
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
      const fps = sport ? await framesPerSec(video) : null;
      const perSec = sport && (fps === null || fps >= SPORT_FROM) ? SPORT_PER_SEC : FINE_PER_SEC;
      const samples = [];
      const count = Math.max(1, Math.floor(duration * SAMPLES_PER_SEC));
      // 録画のこまの間隔は、そろっていないことがある。出たこまの本当の時刻を端末が教えてくれるなら、それを残す
      let watching = !!video.requestVideoFrameCallback;
      let shown = null;
      let silent = 0;
      const readAt = async t => {
        while (hold && hold()) await new Promise(r => setTimeout(r, 300));
        stopIf(signal);
        let watch = null;
        const drawn = watching && new Promise(r => { watch = video.requestVideoFrameCallback((_, info) => r(info.mediaTime)); });
        const sought = waitFor(video, 'seeked');
        video.currentTime = Math.min(t + 0.001, duration);
        await sought;
        if (watching) {
          // 前と同じこまのままなら、知らせは来ない。一度も来ない端末では、待つのをやめる
          const real = await Promise.race([drawn, new Promise(r => setTimeout(r, 200))]);
          if (real !== undefined) shown = real;
          else video.cancelVideoFrameCallback(watch);
          if (shown === null && ++silent >= 3) watching = false;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const sample = await readPoints(canvas, t);
        if (shown !== null && shown > t - 0.09 && shown <= t + 0.002) sample.t = Number(shown.toFixed(3));
        return sample;
      };
      for (let i = 0; i < count; i++) {
        samples.push(await readAt(i / SAMPLES_PER_SEC));
        if (onProgress) onProgress((i + 1) / count * 0.6);
      }
      const fine = await measureQuick(samples, canvas, perSec, readAt, ratio => onProgress && onProgress(0.6 + ratio * 0.4));
      return { version: VERSION, kind: 'video', w: canvas.width, h: canvas.height, duration, samples, ...(fine.length && { fine }), ...(sport && { fps, perSec }) };
    } finally {
      video.removeAttribute('src');
      video.load();
      video.remove();
      URL.revokeObjectURL(url);
    }
  }

  /** 点の位置を読む。一度に1つずつ調べる。sport … 速く動く所を60こまで読む。hold が true を返す間（録画中など）は、進めずに待つ */
  function measure(blob, type, { sport = false, signal, onProgress, hold } = {}) {
    const run = queue.then(async () => {
      stopIf(signal);
      await preparePose();
      const data = await (type === 'video' ? measureVideo(blob, sport, signal, onProgress, hold) : measurePhoto(blob, signal));
      stopIf(signal);
      return data;
    });
    queue = run.catch(() => {});
    return run;
  }

  return { VERSION, SPORT_PER_SEC, POINTS, measure, describe, drawPoints, lengthOf };
})();

if (typeof module !== 'undefined') module.exports = Analysis;
