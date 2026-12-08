module.exports = function (nodecg) {
  // Replicantの初期化
  const stopwatch = nodecg.Replicant('stopwatch', {
    defaultValue: { state: 'stopped', startTime: 0, offset: 0, formatted: '00:00:00' }
  });
  nodecg.Replicant('runners', { defaultValue: ['Player 1', 'Player 2', 'Player 3', 'Player 4'] });
  nodecg.Replicant('points', { defaultValue: [0, 0, 0, 0] });

  let timerInterval;

  function formatTime(ms) {
    const safeMs = Math.max(0, ms);
    const h = Math.floor(safeMs / 3600000).toString().padStart(2, '0');
    const m = Math.floor((safeMs % 3600000) / 60000).toString().padStart(2, '0');
    const s = Math.floor((safeMs % 60000) / 1000).toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function updateTime() {
    if (stopwatch.value.state !== 'running') return;
    const now = Date.now();
    const elapsed = now - stopwatch.value.startTime + stopwatch.value.offset;
    stopwatch.value.formatted = formatTime(elapsed);
  }

  nodecg.listenFor('startTimer', () => {
    if (stopwatch.value.state === 'running') return;
    stopwatch.value.startTime = Date.now();
    stopwatch.value.state = 'running';
    timerInterval = setInterval(updateTime, 100); // 描画更新用に100ms周期で回す
  });

  nodecg.listenFor('stopTimer', () => {
    if (stopwatch.value.state !== 'running') return;
    clearInterval(timerInterval);
    stopwatch.value.offset += Date.now() - stopwatch.value.startTime;
    stopwatch.value.state = 'stopped';
  });

  nodecg.listenFor('resetTimer', () => {
    clearInterval(timerInterval);
    stopwatch.value = { state: 'stopped', startTime: 0, offset: 0, formatted: '00:00:00' };
  });

  // 初期値・任意時間のセット
  nodecg.listenFor('setTimer', (totalMs) => {
    const ms = Math.max(0, Number(totalMs) || 0);
    stopwatch.value.offset = ms;
    if (stopwatch.value.state === 'running') {
      stopwatch.value.startTime = Date.now();
    }
    stopwatch.value.formatted = formatTime(ms);
  });

  // =======================================================
  // 優勢度ポーリング（ラップ順位1〜4 ＆ チェックボックス両対応）
  // =======================================================
  const GAS_URL = 'https://script.google.com/macros/s/AKfycbxch0-Zu6IYcLvWnD6DYS5XzFRF-bVgdEa7d4FYI-b1i862QDHycgBCARHTldbHC9pl/exec';
  const POLL_INTERVAL_MS = 3000; // 3秒おきに取得
  const TEAM_LABELS = ['Aチーム', 'Bチーム', 'Cチーム', 'Dチーム'];

  const advantageRep = nodecg.Replicant('advantageData', {
    defaultValue: {
      percentages: [25.0, 25.0, 25.0, 25.0],
      deltas: [0, 0, 0, 0],
      scores: [0, 0, 0, 0],
      ticker: {
        teamIndex: -1,
        teamName: 'SYSTEM',
        reason: '戦況データを監視中...',
        deltaText: '',
        isPositive: true,
        timestamp: 0
      }
    }
  });

  let prevPercentages = null;
  let prevItemMap = null; // key: `${row}_${teamIdx}` -> { active, rank, points, title }

  async function pollAdvantageSheet() {
    if (!GAS_URL || GAS_URL.includes('ここにGAS')) return;

    try {
      const res = await fetch(GAS_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      const currPct = data.percentages;
      const currItemMap = new Map();
      for (const item of data.items) {
        if (!item.states) continue;
        item.states.forEach((st, tIdx) => {
          currItemMap.set(`${item.row}_${tIdx}`, {
            active: st.active,
            rank: st.rank,       // 0ならチェック項目、1〜4ならラップ順位
            points: st.points,
            title: item.title
          });
        });
      }

      // 初回取得時はベースライン保存のみ（ティッカー誤発火防止）
      if (!prevPercentages || !prevItemMap) {
        prevPercentages = [...currPct];
        prevItemMap = currItemMap;
        advantageRep.value = {
          ...advantageRep.value,
          percentages: currPct,
          scores: data.scores
        };
        return;
      }

      // 優勢度の変化チェック
      const rawDeltas = currPct.map((p, i) => Number((p - prevPercentages[i]).toFixed(1)));
      const hasPctChange = rawDeltas.some(d => d !== 0);

      // 新しくONになったチェック、または新しく入力・変更されたラップ順位を検出
      let detectedEvent = null;
      for (const [key, curr] of currItemMap.entries()) {
        const prev = prevItemMap.get(key);
        const wasActive = prev ? prev.active : false;
        const prevRank = prev ? prev.rank : 0;

        if (curr.active && (!wasActive || curr.rank !== prevRank)) {
          const tIdx = Number(key.split('_')[1]);
          const d = rawDeltas[tIdx];
          const reasonText = curr.rank > 0
            ? `${curr.title}（${curr.rank}位通過！）`
            : curr.title;

          detectedEvent = {
            teamIndex: tIdx,
            teamName: TEAM_LABELS[tIdx],
            reason: reasonText,
            deltaText: d > 0 ? `+${d.toFixed(1)}%` : (d < 0 ? `${d.toFixed(1)}%` : ''),
            isPositive: curr.points >= 0,
            timestamp: Date.now()
          };
          break; // 複数同時変更時は先頭を採用
        }
      }

      // 変化があった場合のみ Replicant を更新
      if (hasPctChange || detectedEvent) {
        advantageRep.value = {
          percentages: currPct,
          deltas: hasPctChange ? rawDeltas : advantageRep.value.deltas,
          scores: data.scores,
          ticker: detectedEvent || advantageRep.value.ticker
        };
      }

      prevPercentages = [...currPct];
      prevItemMap = currItemMap;
    } catch (err) {
      nodecg.log.error('[AdvantagePoll] 取得エラー:', err.message);
    }
  }

  setInterval(pollAdvantageSheet, POLL_INTERVAL_MS);
  pollAdvantageSheet();
};
