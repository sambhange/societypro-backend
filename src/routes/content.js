const express = require('express');
const pool    = require('../db/pool');
const auth    = require('../middleware/auth');

// Society isolation: every route needs a logged-in user with a society
const scope = (req, res, next) => {
  const sid = req.user && req.user.society_id;
  if (!sid) return res.status(403).json({ success: false, message: 'No society' });
  req.sid = sid;
  next();
};

// ═══════════════════════════════════════════════════════════════════════════
//  ANNOUNCEMENTS
// ═══════════════════════════════════════════════════════════════════════════
const announceRouter = express.Router();

announceRouter.get('/', auth, scope, async (req, res) => {
  try {
    const { type, pinned } = req.query;
    let query = 'SELECT * FROM announcements WHERE society_id = $1';
    const params = [req.sid];
    if (type)   { params.push(type);   query += ` AND type = $${params.length}`; }
    if (pinned) { params.push(pinned === 'true'); query += ` AND pinned = $${params.length}`; }
    query += ' ORDER BY pinned DESC, created_at DESC';
    const { rows } = await pool.query(query, params);
    res.json({ success: true, count: rows.length, announcements: rows });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

announceRouter.post('/', auth, scope, async (req, res) => {
  try {
    const { title, body, type, pinned, posted_by } = req.body;
    if (!title || !body) return res.status(400).json({ success: false, message: 'Title and body required.' });
    const { rows } = await pool.query(
      `INSERT INTO announcements (title, body, type, pinned, posted_by, society_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [title, body, type || 'info', pinned || false, posted_by || 'Society Admin', req.sid]
    );
    res.status(201).json({ success: true, announcement: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

announceRouter.put('/:id', auth, scope, async (req, res) => {
  try {
    const { title, body, type, pinned } = req.body;
    const { rows } = await pool.query(
      `UPDATE announcements SET title=$1, body=$2, type=$3, pinned=$4, updated_at=NOW() WHERE id=$5 AND society_id=$6 RETURNING *`,
      [title, body, type, pinned, req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found.' });
    res.json({ success: true, announcement: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

announceRouter.patch('/:id/pin', auth, scope, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE announcements SET pinned = NOT pinned, updated_at=NOW() WHERE id=$1 AND society_id=$2 RETURNING *`,
      [req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found.' });
    res.json({ success: true, announcement: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

announceRouter.delete('/:id', auth, scope, async (req, res) => {
  try {
    await pool.query('DELETE FROM announcements WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    res.json({ success: true, message: 'Deleted.' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});


// ═══════════════════════════════════════════════════════════════════════════
//  MEETINGS
// ═══════════════════════════════════════════════════════════════════════════
const meetingsRouter = express.Router();

meetingsRouter.get('/', auth, scope, async (req, res) => {
  try {
    const { status } = req.query;
    let query = 'SELECT * FROM meetings WHERE society_id = $1';
    const params = [req.sid];
    if (status) { params.push(status); query += ` AND status = $${params.length}`; }
    query += ' ORDER BY date DESC';
    const { rows } = await pool.query(query, params);
    res.json({ success: true, meetings: rows });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

meetingsRouter.get('/:id', auth, scope, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM meetings WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found.' });
    res.json({ success: true, meeting: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

meetingsRouter.post('/', auth, scope, async (req, res) => {
  try {
    const { title, date, time, venue, agenda } = req.body;
    if (!title || !date) return res.status(400).json({ success: false, message: 'Title and date required.' });
    const { rows } = await pool.query(
      `INSERT INTO meetings (title, date, time, venue, agenda, society_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [title, date, time, venue, agenda, req.sid]
    );
    res.status(201).json({ success: true, meeting: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

meetingsRouter.put('/:id', auth, scope, async (req, res) => {
  try {
    const { title, date, time, venue, agenda, status, attendees, minutes } = req.body;
    const { rows } = await pool.query(
      `UPDATE meetings SET title=$1, date=$2, time=$3, venue=$4, agenda=$5,
       status=$6, attendees=$7, minutes=$8, updated_at=NOW() WHERE id=$9 AND society_id=$10 RETURNING *`,
      [title, date, time, venue, agenda, status, attendees, minutes, req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found.' });
    res.json({ success: true, meeting: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

meetingsRouter.patch('/:id/complete', auth, scope, async (req, res) => {
  try {
    const { attendees, minutes } = req.body;
    const { rows } = await pool.query(
      `UPDATE meetings SET status='Completed', attendees=$1, minutes=$2, updated_at=NOW() WHERE id=$3 AND society_id=$4 RETURNING *`,
      [attendees || 0, minutes, req.params.id, req.sid]
    );
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found.' });
    res.json({ success: true, meeting: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

meetingsRouter.delete('/:id', auth, scope, async (req, res) => {
  try {
    await pool.query('DELETE FROM meetings WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    res.json({ success: true, message: 'Deleted.' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});


// ═══════════════════════════════════════════════════════════════════════════
//  GALLERY
// ═══════════════════════════════════════════════════════════════════════════
const galleryRouter = express.Router();

galleryRouter.get('/', auth, scope, async (req, res) => {
  try {
    const { rows: events } = await pool.query(`
      SELECT ge.*, COUNT(gp.id)::int AS photo_count
      FROM gallery_events ge
      LEFT JOIN gallery_photos gp ON gp.event_id = ge.id AND gp.society_id = ge.society_id
      WHERE ge.society_id = $1
      GROUP BY ge.id ORDER BY ge.date DESC
    `, [req.sid]);
    res.json({ success: true, events });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

galleryRouter.get('/:id/photos', auth, scope, async (req, res) => {
  try {
    const event  = await pool.query('SELECT * FROM gallery_events WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    const photos = await pool.query('SELECT * FROM gallery_photos WHERE event_id=$1 AND society_id=$2 ORDER BY created_at DESC', [req.params.id, req.sid]);
    if (!event.rows.length) return res.status(404).json({ success: false, message: 'Event not found.' });
    res.json({ success: true, event: event.rows[0], photos: photos.rows });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

galleryRouter.post('/', auth, scope, async (req, res) => {
  try {
    const { title, description, date, tag, emoji } = req.body;
    if (!title) return res.status(400).json({ success: false, message: 'Title required.' });
    const { rows } = await pool.query(
      `INSERT INTO gallery_events (title, description, date, tag, emoji, society_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [title, description, date, tag, emoji || '🎉', req.sid]
    );
    res.status(201).json({ success: true, event: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// POST /api/gallery/:id/photos — upload photo URL (Cloudinary URL from frontend)
galleryRouter.post('/:id/photos', auth, scope, async (req, res) => {
  try {
    const { url, public_id, caption } = req.body;
    if (!url) return res.status(400).json({ success: false, message: 'Photo URL required.' });
    const own = await pool.query('SELECT id FROM gallery_events WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    if (!own.rows.length) return res.status(404).json({ success: false, message: 'Event not found.' });
    const { rows } = await pool.query(
      `INSERT INTO gallery_photos (event_id, url, public_id, caption, uploaded_by, society_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.params.id, url, public_id, caption, req.admin?.name, req.sid]
    );
    res.status(201).json({ success: true, photo: rows[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

galleryRouter.delete('/photos/:photoId', auth, scope, async (req, res) => {
  try {
    await pool.query('DELETE FROM gallery_photos WHERE id=$1 AND society_id=$2', [req.params.photoId, req.sid]);
    res.json({ success: true, message: 'Photo deleted.' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

galleryRouter.delete('/:id', auth, scope, async (req, res) => {
  try {
    await pool.query('DELETE FROM gallery_photos WHERE event_id=$1 AND society_id=$2', [req.params.id, req.sid]);
    await pool.query('DELETE FROM gallery_events WHERE id=$1 AND society_id=$2', [req.params.id, req.sid]);
    res.json({ success: true, message: 'Event and all photos deleted.' });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

module.exports = { announceRouter, meetingsRouter, galleryRouter };
