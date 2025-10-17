// index.js
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const morgan = require('morgan');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());
app.use(morgan('tiny'));

// -- In-memory data (demo)
let products = [
  { id: 'p1', name: 'Plain T-Shirt', price: 299, stock: 50, description: 'Cotton tee' },
  { id: 'p2', name: 'Coffee Mug', price: 199, stock: 100, description: '11oz ceramic mug' },
];

let orders = [];

/* Helpers */
function findProduct(id) {
  return products.find(p => p.id === id);
}
function calculateTotal(items) {
  return items.reduce((sum, it) => {
    const p = findProduct(it.productId);
    return sum + (p.price * it.quantity);
  }, 0);
}
function adjustStock(items, delta) {
  // delta = -1 to reduce, +1 to add back
  for (const it of items) {
    const p = findProduct(it.productId);
    if (p) p.stock += delta * it.quantity;
  }
}
const VALID_STATUSES = ['pending','confirmed','shipped','delivered','cancelled'];

/* PRODUCT ROUTES */
app.get('/products', (req, res) => res.json(products));

app.get('/products/:id', (req, res) => {
  const p = findProduct(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  res.json(p);
});

app.post('/products', (req, res) => {
  const { name, price, stock = 0, description = '' } = req.body;
  if (!name || price == null) return res.status(400).json({ error: 'name and price required' });
  const newP = { id: uuidv4(), name, price, stock, description };
  products.push(newP);
  res.status(201).json(newP);
});

app.put('/products/:id', (req, res) => {
  const p = findProduct(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  const { name, price, stock, description } = req.body;
  if (name !== undefined) p.name = name;
  if (price !== undefined) p.price = price;
  if (stock !== undefined) p.stock = stock;
  if (description !== undefined) p.description = description;
  res.json(p);
});

app.delete('/products/:id', (req, res) => {
  const idx = products.findIndex(p => p.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Product not found' });
  const removed = products.splice(idx, 1)[0];
  res.json({ ok: true, removed });
});

/* ORDER ROUTES */
app.post('/orders', (req, res) => {
  const { customer, items } = req.body;
  if (!customer || !items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'customer and items array required' });
  }

  // Validate product existence and stock
  for (const it of items) {
    const p = findProduct(it.productId);
    if (!p) return res.status(400).json({ error: `Product ${it.productId} not found` });
    if (!Number.isInteger(it.quantity) || it.quantity <= 0) return res.status(400).json({ error: 'Invalid quantity' });
    if (p.stock < it.quantity) return res.status(400).json({ error: `Insufficient stock for ${p.name}` });
  }

  // Reserve stock
  adjustStock(items, -1);

  // Build order snapshot (store price at time of order)
  const itemsSnapshot = items.map(it => {
    const p = findProduct(it.productId);
    return { productId: it.productId, quantity: it.quantity, price: p.price };
  });
  const total = calculateTotal(items);

  const order = {
    id: uuidv4(),
    customer,          // { name, email, address }
    items: itemsSnapshot,
    total,
    status: 'pending',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  orders.push(order);
  res.status(201).json(order);
});

app.get('/orders', (req, res) => {
  // optional filters: ?status=shipped or ?email=x
  const { status, email } = req.query;
  let result = orders;
  if (status) result = result.filter(o => o.status === status);
  if (email) result = result.filter(o => o.customer && o.customer.email === email);
  res.json(result);
});

app.get('/orders/:id', (req, res) => {
  const o = orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
});

// Update order (only allowed if status is pending)
app.put('/orders/:id', (req, res) => {
  const o = orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  if (o.status !== 'pending') return res.status(400).json({ error: 'Only pending orders can be edited' });

  const { customer, items } = req.body;
  if (customer) o.customer = customer;

  if (items) {
    // restore previous stock, check new items, then reserve
    adjustStock(o.items, +1); // give back previous quantities
    for (const it of items) {
      const p = findProduct(it.productId);
      if (!p) return res.status(400).json({ error: `Product ${it.productId} not found` });
      if (p.stock < it.quantity) {
        // rollback restore and return error
        adjustStock(o.items, -1);
        return res.status(400).json({ error: `Insufficient stock for ${p.name}` });
      }
    }
    adjustStock(items, -1); // reserve new items
    o.items = items.map(it => ({ productId: it.productId, quantity: it.quantity, price: findProduct(it.productId).price }));
    o.total = calculateTotal(items);
  }

  o.updatedAt = new Date().toISOString();
  res.json(o);
});

// Update only status
app.patch('/orders/:id/status', (req, res) => {
  const { status } = req.body;
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });

  const o = orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });

  // Basic allowed transitions:
  const from = o.status;
  const allowed = {
    pending: ['confirmed','cancelled'],
    confirmed: ['shipped','cancelled'],
    shipped: ['delivered'],
    delivered: [],
    cancelled: []
  };
  if (!allowed[from].includes(status)) {
    return res.status(400).json({ error: `Cannot change status from ${from} to ${status}` });
  }

  // If cancelling, restock
  if (status === 'cancelled') adjustStock(o.items, +1);

  o.status = status;
  o.updatedAt = new Date().toISOString();
  res.json({ id: o.id, status: o.status, updatedAt: o.updatedAt });
});

// Track status
app.get('/orders/:id/status', (req, res) => {
  const o = orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json({ id: o.id, status: o.status, updatedAt: o.updatedAt });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`API running on http://localhost:${PORT}`));
