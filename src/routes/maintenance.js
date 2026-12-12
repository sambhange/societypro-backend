const express = require('express');
const pool    = require('../db/pool');
const auth    = require('../middleware/auth');
const router  = express.Router();


// Every route needs a logged-in user that belongs to a society
router.use(auth, (req, res, next) => {
  if (!req.user || !req.user.society_id)
    return res.status(403).json({ success: false, message: 'No society' });
  req.sid = req.user.society_id;
  next();
});

// GET /api/maintenance?month=April 2025
router.get('/', async (req, res) => {
  try {
    const society_id = req.sid;
    const { month, status, flat } = req.query;
    let query = 'SELECT * FROM maintenance WHERE 1=1';
    const params = [];

    if (society_id) { params.push(society_id); query += ` AND society_id = $${params.length}`; }
    if (month)  { params.push(month);   query += ` AND month = $${params.length}`; }
    if (status) { params.push(status);  query += ` AND status = $${params.length}`; }
    if (flat)   { params.push(flat);    query += ` AND flat ILIKE $${params.length}`; }

    query += ' ORDER BY flat ASC';
    const { rows } = await pool.query(query, params);

    const summary = {
      total:         rows.length,
      paid:          rows.filter(r => r.status === 'Paid').length,
      pending:       rows.filter(r => r.status === 'Pending').length,
      overdue:       rows.filter(r => r.status === 'Overdue').length,
      total_collected: rows.filter(r => r.status === 'Paid').reduce((s, r) => s + Number(r.amount), 0),
      total_pending:   rows.filter(r => r.status !== 'Paid').reduce((s, r) => s + Number(r.amount), 0),
    };

    res.json({ success: true, summary, records: rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/maintenance/:id
router.get('/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM maintenance WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Record not found.' });
    res.json({ success: true, record: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/maintenance — add single record
router.post('/', async (req, res) => {
  try {
    const { tenant_id, flat, name, month, amount, mode, notes } = req.body;
    if (!flat || !month) return res.status(400).json({ success: false, message: 'Flat and month required.' });
    const society_id = req.sid;
    await pool.query(`ALTER TABLE maintenance ADD COLUMN IF NOT EXISTS society_id INTEGER`).catch(()=>{});

    const { rows } = await pool.query(
      `INSERT INTO maintenance (tenant_id, flat, name, month, amount, mode, notes, society_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [tenant_id, flat, name, month, amount || 2500, mode, notes, society_id]
    );
    res.status(201).json({ success: true, record: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// POST /api/maintenance/bulk-generate — auto-create records for all tenants for a month
router.post('/bulk-generate', async (req, res) => {
  try {
    const { month, amount = 2500 } = req.body;
    if (!month) return res.status(400).json({ success: false, message: 'Month is required.' });

    const society_id = req.sid;
    await pool.query(`ALTER TABLE maintenance ADD COLUMN IF NOT EXISTS society_id INTEGER`).catch(()=>{});

    const existing = await pool.query(
      'SELECT flat FROM maintenance WHERE month = $1 AND society_id = $2',
      [month, society_id]
    );
    const existingFlats = new Set(existing.rows.map(r => r.flat));

    const tenants = await pool.query(
      "SELECT id, flat, name FROM tenants WHERE status = 'Active' AND society_id = $1",
      [society_id]
    );
    const newRecords = tenants.rows.filter(t => !existingFlats.has(t.flat));

    if (!newRecords.length) {
      return res.json({ success: true, message: 'Records already exist for all active tenants.', created: 0 });
    }

    const values = newRecords.map((t, i) =>
      `($${i * 5 + 1},$${i * 5 + 2},$${i * 5 + 3},$${i * 5 + 4},$${i * 5 + 5})`
    ).join(',');

    const params = newRecords.flatMap(t => [t.id, t.flat, t.name, month, society_id]);
    // amount and status defaults applied by DB
    await pool.query(
      `INSERT INTO maintenance (tenant_id, flat, name, month, society_id) VALUES ${values}`,
      params
    );

    res.json({ success: true, message: `${newRecords.length} records created for ${month}`, created: newRecords.length });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/maintenance/:id/mark-paid
router.put('/:id/mark-paid', async (req, res) => {
  try {
    const { mode, txn_id, notes } = req.body;
    const { rows } = await pool.query(
      `UPDATE maintenance SET status='Paid', paid_on=CURRENT_DATE, mode=$1, txn_id=$2, notes=$3, updated_at=NOW()
       WHERE id=$4 AND society_id=$5 RETURNING *`,
      [mode || 'Cash', txn_id, notes, req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Record not found.' });
    res.json({ success: true, record: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// PUT /api/maintenance/:id — update record
router.put('/:id', async (req, res) => {
  try {
    const { status, amount, paid_on, txn_id, mode, notes } = req.body;
    const { rows } = await pool.query(
      `UPDATE maintenance SET status=$1, amount=$2, paid_on=$3, txn_id=$4, mode=$5, notes=$6, updated_at=NOW()
       WHERE id=$7 AND society_id=$8 RETURNING *`,
      [status, amount, paid_on, txn_id, mode, notes, req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Record not found.' });
    res.json({ success: true, record: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// DELETE /api/maintenance/:id
router.delete('/:id', async (req, res) => {
  try {
    const { rows } = await pool.query('DELETE FROM maintenance WHERE id=$1 AND society_id=$2 RETURNING id', [req.params.id, req.sid]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Record not found.' });
    res.json({ success: true, message: 'Record deleted.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// GET /api/maintenance/months — get list of distinct months
router.get('/meta/months', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT DISTINCT month FROM maintenance WHERE society_id=$1 ORDER BY month DESC', [req.sid]);
    res.json({ success: true, months: rows.map(r => r.month) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
