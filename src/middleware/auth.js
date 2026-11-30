const jwt  = require('jsonwebtoken');
const pool = require('../db/pool');

const auth = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'No token provided. Please login.' });
  }

  const token = header.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'societypro-secret-2025');
    req.admin = decoded;
    req.user  = decoded; // alias so routes can use req.user.society_id

    // ── Trial / subscription expiry check ────────────────────────────────────
    // Skip for super admins and demo societies
    if (decoded.society_id && decoded.role !== 'super_admin') {
      try {
        const soc = await pool.query(
          'SELECT status, trial_ends_at, is_demo, plan FROM societies WHERE id=$1',
          [decoded.society_id]
        );
        if (soc.rows.length > 0) {
          const s = soc.rows[0];
          // Demo is always active
          if (!s.is_demo) {
            if (s.status === 'suspended') {
              return res.status(403).json({
                success: false,
                code: 'ACCOUNT_SUSPENDED',
                message: 'Your account has been suspended. Please contact SocietyPro support.',
              });
            }
            if (s.status === 'trial' && s.trial_ends_at && new Date(s.trial_ends_at) < new Date()) {
              // Auto-mark expired in DB
              await pool.query("UPDATE societies SET status='expired' WHERE id=$1", [decoded.society_id]).catch(()=>{});
              return res.status(403).json({
                success: false,
                code: 'TRIAL_EXPIRED',
                message: 'Your 30-day free trial has ended. Please contact SocietyPro to activate your subscription.',
                trial_ended_at: s.trial_ends_at,
              });
            }
            if (s.status === 'expired') {
              return res.status(403).json({
                success: false,
                code: 'TRIAL_EXPIRED',
                message: 'Your free trial has ended. Please contact SocietyPro to activate your subscription.',
              });
            }
          }
        }
      } catch(_) {
        // If DB check fails, allow request through — don't block on infra error
      }
    }

    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
};

module.exports = auth;
