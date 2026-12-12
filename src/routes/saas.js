const express = require('express');
const router  = express.Router();
const pool    = require('../db/pool');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');

// ── Lazy Razorpay init — only when keys are available ─────────────────────────
const getRazorpay = () => {
  const keyId     = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || keyId.includes('placeholder') || !keySecret || keySecret.includes('placeholder')) {
    return null;
  }
  const Razorpay = require('razorpay');
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
};

// ── GET /api/saas/plans ────────────────────────────────────────────────────────
router.get('/plans', async (req, res) => {
  try {
    const plans = [
      { id:1, name:'Starter',  slug:'starter',  price_per_flat:25, max_flats:50,   features:['Dashboard & Reports','Tenant Management','Maintenance Billing','Announcements','Meetings','Gallery'] },
      { id:2, name:'Standard', slug:'standard', price_per_flat:40, max_flats:200,  features:['Everything in Starter','Visitor Log','Parking Management','Complaints Tracker','Community Forum','Polls & Voting','Committee Management','File Repository'] },
      { id:3, name:'Premium',  slug:'premium',  price_per_flat:60, max_flats:null, features:['Everything in Standard','Facility Booking','Home Services','Properties Marketplace','SMS Alerts','Priority Support','White-label'] },
    ];
    res.json({ success:true, plans });
  } catch (err) {
    res.status(500).json({ success:false, message:err.message });
  }
});

// ── POST /api/saas/register ────────────────────────────────────────────────────
router.post('/register', async (req, res) => {
  const {
    name, address, city, state, pincode, reg_number, established,
    total_flats, wings, maintenance_amount,
    secretary_name, secretary_email, secretary_phone, password,
    plan_slug, billing_cycle
  } = req.body;

  if (!name || !secretary_email || !password) {
    return res.status(400).json({ success:false, message:'Society name, email and password are required' });
  }

  try {
    // Check if email already exists (check both admins AND societies tables)
    const [existingAdmin, existingSociety] = await Promise.all([
      pool.query('SELECT id FROM admins WHERE LOWER(email) = LOWER($1)', [secretary_email]).catch(() => ({ rows: [] })),
      pool.query('SELECT id FROM societies WHERE LOWER(secretary_email) = LOWER($1)', [secretary_email]).catch(() => ({ rows: [] })),
    ]);

    if (existingAdmin.rows.length > 0 || existingSociety.rows.length > 0) {
      return res.status(400).json({ success:false, message:'Email already registered. Please login instead.' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create society — slug = lowercase name with dashes + timestamp for uniqueness
    let societyId;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now();
    try {
      const societyResult = await pool.query(`
        INSERT INTO societies (
          name, slug, address, city, state, pincode, total_flats, wings,
          secretary_name, secretary_email, secretary_phone, password,
          status, plan, trial_ends_at, created_at
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'trial',$13,NOW() + INTERVAL '30 days',NOW())
        RETURNING id`,
        [
          name, slug,
          address||'', city||'', state||'', pincode||'',
          parseInt(total_flats)||50,
          (Array.isArray(wings) ? wings : String(wings||'A').split(/[\s,]+/)).map(w=>String(w).trim()).filter(Boolean),
          secretary_name||name, secretary_email, secretary_phone||'', hashedPassword,
          plan_slug||'starter'
        ]
      );
      societyId = societyResult.rows[0].id;
      console.log(`✅ Society created: ${name} (id=${societyId})`);
    } catch (e) {
      console.error('Society insert failed:', e.message);
      return res.status(500).json({ success:false, message:'Could not create society: ' + e.message });
    }

    // Ensure admins table has society_id column
    await pool.query(`ALTER TABLE admins ADD COLUMN IF NOT EXISTS society_id INTEGER`).catch(() => {});

    // Create admin user
    let adminId = null;
    try {
      const adminResult = await pool.query(`
        INSERT INTO admins (name, email, phone, password, role, society_id, created_at)
        VALUES ($1,$2,$3,$4,'secretary',$5,NOW())
        RETURNING id`,
        [secretary_name||name, secretary_email, secretary_phone||'', hashedPassword, societyId]
      );
      adminId = adminResult.rows[0].id;
      console.log(`✅ Admin created in admins table: ${secretary_email} (id=${adminId})`);
    } catch (e) {
      console.log('admins insert failed:', e.message);
    }

    // Fallback: try tenants table
    if (!adminId) {
      try {
        await pool.query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS password VARCHAR(255)`).catch(() => {});
        await pool.query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS role VARCHAR(50)`).catch(() => {});
        await pool.query(`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS society_id INTEGER`).catch(() => {});
        const tenantResult = await pool.query(`
          INSERT INTO tenants (name, email, phone, password, role, flat, society_id, created_at)
          VALUES ($1,$2,$3,$4,'admin','ADMIN',$5,NOW())
          ON CONFLICT (email) DO NOTHING
          RETURNING id`,
          [secretary_name||name, secretary_email, secretary_phone||'', hashedPassword, societyId]
        );
        if (tenantResult.rows.length > 0) adminId = tenantResult.rows[0].id;
        console.log(`✅ Admin created in tenants table: ${secretary_email}`);
      } catch (e2) {
        console.log('tenants insert also failed:', e2.message);
      }
    }

    if (!adminId) {
      return res.status(500).json({ success: false, message: 'Could not create admin account. Please try again.' });
    }

    // Generate token using admin's real ID
    const token = jwt.sign(
      { id: adminId, email: secretary_email, role: 'secretary', society_id: societyId },
      process.env.JWT_SECRET || 'societypro-secret-2025',
      { expiresIn: '30d' }
    );

    res.json({
      success: true,
      message: 'Society registered successfully! Your 30-day free trial has started.',
      token,
      society: { id: societyId, name, plan: plan_slug||'starter' },
      user: { name: secretary_name, email: secretary_email, role: 'secretary' }
    });

  } catch (err) {
    console.error('Registration error:', err.message);
    res.status(500).json({ success:false, message:'Registration failed: ' + err.message });
  }
});

// ── POST /api/saas/create-order ────────────────────────────────────────────────
router.post('/create-order', async (req, res) => {
  try {
    const { amount, currency = 'INR', receipt } = req.body;
    const rz = getRazorpay();
    if (!rz) {
      return res.json({ success:false, message:'Payment gateway not configured. Contact admin.' });
    }
    const order = await rz.orders.create({ amount: amount * 100, currency, receipt });
    res.json({ success:true, order });
  } catch (err) {
    res.status(500).json({ success:false, message:err.message });
  }
});

// ── GET /api/saas/societies ────────────────────────────────────────────────────
router.get('/societies', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, city, state, total_flats, status, plan, created_at FROM societies ORDER BY created_at DESC'
    ).catch(() => ({ rows: [] }));
    res.json({ success:true, societies: result.rows });
  } catch (err) {
    res.status(500).json({ success:false, message:err.message });
  }
});

module.exports = router;
