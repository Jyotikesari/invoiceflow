import express from 'express';
import { Quote } from '../models/quote.model.js';
import { Invoice } from '../models/invoice.model.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { workspace } from '../middleware/workspace.js';
import { requireRole } from '../middleware/role.middleware.js';
import { parsePagination } from '../utils/validation.js';
import { createQuote, ownedQuote, convertQuote } from '../services/quote.service.js';
import { generateInvoicePdf } from '../services/pdf.service.js';

const router = express.Router();
router.use(authMiddleware, workspace('billing'), requireRole('FREELANCER'));

router.get('/', async (req, res, next) => {
  try {
    const { page, limit } = parsePagination(req.query, 20);
    const query = { freelancer: req.user._id };
    if (req.get('X-Currency')) query.currency = req.currency;
    const [quotes, total] = await Promise.all([
      Quote.find(query).select('number recipient.name total currency validUntil conversionStartedAt convertedAt').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Quote.countDocuments(query),
    ]);
    res.json({ quotes, total, page, pages: Math.ceil(total / limit) });
  } catch (error) { next(error); }
});
router.post('/', async (req, res, next) => {
  try { res.status(201).json({ quote: await createQuote(req.user, req.body) }); }
  catch (error) { next(error); }
});
router.get('/:id', async (req, res, next) => {
  try {
    const quote = await ownedQuote(req.user._id, req.params.id);
    const invoice = await Invoice.findOne({ _id: quote._id, freelancer: req.user._id, sourceQuote: quote._id }).select('_id number status').lean();
    res.json({ quote, invoice });
  } catch (error) { next(error); }
});
router.post('/:id/convert', async (req, res, next) => {
  try {
    const result = await convertQuote(req.user._id, req.params.id, req.body);
    res.status(result.created ? 201 : 200).json({ invoice: result.invoice });
  } catch (error) { next(error); }
});
router.get('/:id/pdf', async (req, res, next) => {
  try {
    const quote = await ownedQuote(req.user._id, req.params.id);
    const pdf = await generateInvoicePdf({ ...quote.toObject(), client: quote.recipient }, [], quote.seller, { quotation: true });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${quote.number}.pdf"`);
    pdf.pipe(res);
  } catch (error) { next(error); }
});

export default router;
