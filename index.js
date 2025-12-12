const express = require('express');
const bodyParser = require('body-parser');
const mercadopago = require('mercadopago');
const admin = require('firebase-admin');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(bodyParser.json());

// ---------- CONFIG from ENV ----------
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || '';
const FIREBASE_SERVICE_ACCOUNT = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || null;

if(!MP_ACCESS_TOKEN) {
  console.error('MP_ACCESS_TOKEN não definido');
} else {
  mercadopago.configure({ access_token: MP_ACCESS_TOKEN });
}

// Inicializar Firebase Admin
if(FIREBASE_SERVICE_ACCOUNT) {
  try {
    const serviceAccount = JSON.parse(FIREBASE_SERVICE_ACCOUNT);
    if(!admin.apps.length) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
  } catch (e) {
    console.error('Erro ao parsear FIREBASE_SERVICE_ACCOUNT_JSON', e);
  }
} else {
  console.error('FIREBASE_SERVICE_ACCOUNT_JSON não definido');
}

const db = admin.firestore();

// ---------- Endpoints ----------
app.get('/', (req, res) => res.send('MP Subscriptions Server OK'));

app.post('/create_preference', async (req, res) => {
  try {
    const { email } = req.body;
    if(!email) return res.status(400).json({ error: 'email required' });

    const preference = {
      items: [{
        title: 'Assinatura Mensal - Player Premium',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: 9.90
      }],
      payer: { email },
      back_urls: {
        success: 'https://SEU-SITE.COM/obrigado',
        pending: 'https://SEU-SITE.COM/pending',
        failure: 'https://SEU-SITE.COM/erro'
      },
      auto_return: 'approved'
    };

    const mpRes = await mercadopago.preferences.create(preference);
    return res.json({ init_point: mpRes.body.init_point, preference_id: mpRes.body.id });
  } catch(err) {
    console.error('create_preference:', err);
    return res.status(500).json({ error: 'erro interno' });
  }
});

app.get('/check_subscription', async (req, res) => {
  try {
    const email = req.query.email;
    if(!email) return res.json({ active: false });

    const doc = await db.collection('subscribers').doc(email).get();
    if(!doc.exists) return res.json({ active: false });

    const data = doc.data();
    const now = Date.now();
    if(data && data.status === 'active' && data.expires_at && data.expires_at > now){
      return res.json({ active: true, expires_at: data.expires_at });
    }
    return res.json({ active: false });
  } catch (err) {
    console.error('check_subscription', err);
    return res.status(500).json({ active: false });
  }
});

app.post('/webhook', async (req, res) => {
  try {
    const body = req.body;
    console.log('webhook body', JSON.stringify(body).slice(0,2000));

    let payment_id = null;
    if(body.type === 'payment' && body.data && body.data.id) payment_id = body.data.id;
    if(body.id) payment_id = body.id;
    if(!payment_id && req.query && req.query.id) payment_id = req.query.id;

    if(!payment_id){
      console.log('Webhook sem payment_id');
      return res.status(200).send('ok');
    }

    const p = await mercadopago.payment.findById(payment_id);
    const payment = p.body || p.response || p;

    const status = payment.status;
    const payerEmail = (payment.payer && (payment.payer.email || payment.payer.email_address)) || null;

    if(status === 'approved' && payerEmail){
      const expires_at = Date.now() + (30 * 24 * 60 * 60 * 1000);
      await db.collection('subscribers').doc(payerEmail).set({
        email: payerEmail,
        status: 'active',
        payment_id,
        approved_at: Date.now(),
        expires_at
      }, { merge: true });
      console.log('Ativado', payerEmail);
    } else if (payerEmail) {
      await db.collection('subscribers').doc(payerEmail).set({
        email: payerEmail,
        status: status
      }, { merge: true });
      console.log('Status atualizado', payerEmail, status);
    }

    return res.status(200).send('ok');
  } catch (err) {
    console.error('erro webhook', err);
    return res.status(500).send('erro');
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, ()=> console.log('Server running on port', PORT));
