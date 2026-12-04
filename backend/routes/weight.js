const express = require('express');
const pool = require('../db');
const router = express.Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.post('/', async (req, res) => {
  const userId = req.user.user_id;
  const lbs = Math.round(Number(req.body.weight_lbs) * 10) / 10;
  const day = req.body.measured_on;

  if (!Number.isFinite(lbs) || lbs < 50 || lbs > 700) {
    return res.status(400).json({ error: 'Weight must be between 50 and 700 lbs.' });
  }
  const t = typeof day === 'string' && DATE_RE.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  // Rejects non-dates (2026-02-31), and dates more than 2 days in the future.
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day ||
      t > Date.now() + 2 * 86400000) {
    return res.status(400).json({ error: 'Invalid date.' });
  }

  try {
    await pool.query(
      `INSERT INTO body_weights (user_id, measured_on, weight_lbs)
       VALUES ($1, $2::date, $3)
       ON CONFLICT (user_id, measured_on)
       DO UPDATE SET weight_lbs = EXCLUDED.weight_lbs, updated_at = now()`,
      [userId, day, lbs],
    );
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Weight insert failed:', err.message);
    res.status(500).json({ error: 'Failed to save weight.' });
  }
});

router.get('/trend', async (req, res) => {
  const userId = req.user.user_id;
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 7), 365);
  try {
    // so the rolling averages at the start of the window are complete.
    const { rows } = await pool.query(
      `SELECT to_char(measured_on, 'YYYY-MM-DD') AS d, weight_lbs::float AS lbs
         FROM body_weights
        WHERE user_id = $1 AND measured_on >= CURRENT_DATE - $2::int
        ORDER BY measured_on`,
      [userId, days + 14],
    );

    const pts = rows.map((r) => ({
      d: r.d,
      n: Date.parse(`${r.d}T00:00:00Z`) / 86400000,
      lbs: r.lbs,
    }));
    // 7-day rolling average: mean of every entry in the 7 days ending on that date.
    pts.forEach((p) => {
      const w = pts.filter((q) => q.n <= p.n && q.n > p.n - 7);
      p.avg7 = w.reduce((s, q) => s + q.lbs, 0) / w.length;
    });

    // Mass velocity: change in the 7-day average vs. about a week earlier, per week.
    let velocity = null;
    const last = pts[pts.length - 1];
    if (last) {
      const prev = [...pts].reverse().find((p) => p.n <= last.n - 7);
      if (prev && last.n - prev.n <= 21) {
        velocity = (last.avg7 - prev.avg7) / ((last.n - prev.n) / 7);
      }
    }

    const r1 = (x) => Math.round(x * 10) / 10;
    res.json({
      entries: pts.map((p) => ({ date: p.d, lbs: p.lbs, avg7: r1(p.avg7) })),
      current_avg: last ? r1(last.avg7) : null,
      latest_date: last ? last.d : null,
      velocity_lbs_per_week: velocity === null ? null : r1(velocity),
    });
  } catch (err) {
    console.error('Weight trend failed:', err.message);
    res.status(500).json({ error: 'Failed to load weight trend.' });
  }
});

module.exports = router;