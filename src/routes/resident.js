const express = require('express');
const pool    = require('../db/pool');
const jwt     = require('jsonwebtoken');
const router  = express.Router();

const JWT_SECRET = process.env.JWT_SECRET || 'societypro-secret-2025';

// ── Middleware: decode resident token ─────────────────────────────────────────
const residentAuth = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer '))
    return res.status(401).json({ success: false, message: 'Login required.' });
  try {
    const decoded = jwt.verify(header.slice(7), JWT_SECRET);
    req.resident = decoded; // { id, email, role, society_id }
    next();
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
};

// ── GET /api/resident/profile ─────────────────────────────────────────────────
router.get('/profile', residentAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.flat, t.name, t.phone, t.email, t.members, t.status,
              t.join_date, t.aadhaar, t.notes, t.society_id,
              s.name AS society_name, s.city, s.state, s.address, s.plan,
              s.secretary_name, s.secretary_phone
       FROM tenants t
       LEFT JOIN societies s ON s.id = t.society_id
       WHERE t.id = $1`,
      [req.resident.id]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Resident not found.' });
    // Strip password
    const { password, ...profile } = rows[0];
    res.json({ success: true, profile });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── GET /api/resident/dues ────────────────────────────────────────────────────
// Returns all maintenance records for this resident's flat + society
router.get('/dues', residentAuth, async (req, res) => {
  try {
    const { id: tenantId, society_id } = req.resident;

    // Get the flat number from tenants table first
    const tRow = await pool.query('SELECT flat FROM tenants WHERE id = $1', [tenantId]);
    if (!tRow.rows.length) return res.status(404).json({ success: false, message: 'Resident not found.' });
    const flat = tRow.rows[0].flat;

    const { rows } = await pool.query(
      `SELECT * FROM maintenance
       WHERE (tenant_id = $1 OR flat = $2)
         AND ($3::int IS NULL OR society_id = $3)
       ORDER BY created_at DESC`,
      [tenantId, flat, society_id || null]
    );

    const summary = {
      total_paid:    rows.filter(r => r.status === 'Paid').reduce((s, r) => s + Number(r.amount || 0), 0),
      total_pending: rows.filter(r => r.status !== 'Paid').reduce((s, r) => s + Number(r.amount || 0), 0),
      pending_months: rows.filter(r => r.status === 'Pending' || r.status === 'Overdue').length,
      paid_months:   rows.filter(r => r.status === 'Paid').length,
      last_paid:     rows.find(r => r.status === 'Paid')?.month || null,
    };

    res.json({ success: true, summary, dues: rows });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── GET /api/resident/complaints ──────────────────────────────────────────────
// Returns complaints filed from this resident's flat
router.get('/complaints', residentAuth, async (req, res) => {
  try {
    const { id: tenantId, society_id } = req.resident;

    const tRow = await pool.query('SELECT flat FROM tenants WHERE id = $1', [tenantId]);
    if (!tRow.rows.length) return res.json({ success: true, complaints: [] });
    const flat = tRow.rows[0].flat;

    const { rows } = await pool.query(
      `SELECT c.*, COUNT(r.id)::int AS reply_count
       FROM complaints c
       LEFT JOIN complaint_replies r ON r.complaint_id = c.id
       WHERE c.flat = $1
         AND ($2::int IS NULL OR c.society_id = $2)
       GROUP BY c.id
       ORDER BY c.created_at DESC`,
      [flat, society_id || null]
    );
    res.json({ success: true, complaints: rows });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── POST /api/resident/complaints ─────────────────────────────────────────────
// Resident raises a new complaint
router.post('/complaints', residentAuth, async (req, res) => {
  try {
    const { category, title, description, priority } = req.body;
    if (!title) return res.status(400).json({ success: false, message: 'Title is required.' });

    const { id: tenantId, society_id } = req.resident;
    const tRow = await pool.query('SELECT flat, name FROM tenants WHERE id = $1', [tenantId]);
    if (!tRow.rows.length) return res.status(404).json({ success: false, message: 'Resident not found.' });
    const { flat, name } = tRow.rows[0];

    const count = await pool.query('SELECT COUNT(*) FROM complaints');
    const ticketNo = `TKT${String(Number(count.rows[0].count) + 1).padStart(3, '0')}`;

    const { rows } = await pool.query(
      `INSERT INTO complaints (ticket_no, flat, name, category, title, description, priority, society_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [ticketNo, flat, name, category || 'general', title, description, priority || 'Medium', society_id]
    );
    res.status(201).json({ success: true, complaint: rows[0] });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── GET /api/resident/notices ─────────────────────────────────────────────────
// Returns announcements for this resident's society
router.get('/notices', residentAuth, async (req, res) => {
  try {
    const { society_id } = req.resident;
    const { rows } = await pool.query(
      `SELECT id, title, content, type, priority, created_at, author
       FROM announcements
       WHERE ($1::int IS NULL OR society_id = $1)
       ORDER BY created_at DESC
       LIMIT 20`,
      [society_id || null]
    );
    res.json({ success: true, notices: rows });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── GET /api/resident/visitors ────────────────────────────────────────────────
// Returns recent visitor entries for this resident's flat
router.get('/visitors', residentAuth, async (req, res) => {
  try {
    const { id: tenantId, society_id } = req.resident;
    const tRow = await pool.query('SELECT flat FROM tenants WHERE id = $1', [tenantId]);
    if (!tRow.rows.length) return res.json({ success: true, visitors: [] });
    const flat = tRow.rows[0].flat;

    const { rows } = await pool.query(
      `SELECT * FROM visitors
       WHERE flat_no = $1
         AND ($2::int IS NULL OR society_id = $2)
       ORDER BY entry_time DESC LIMIT 10`,
      [flat, society_id || null]
    ).catch(() => ({ rows: [] }));

    res.json({ success: true, visitors: rows });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
