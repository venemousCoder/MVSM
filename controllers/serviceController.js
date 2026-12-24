const mongoose = require('mongoose');
const Service = require('../models/Service');
const Review = require('../models/Review');
const Operator = require('../models/Operator');
const Order = require('../models/Order');
const Cart = require('../models/Cart');

// @desc    Get Service Details
// @route   GET /services/:id
exports.getServiceDetails = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            req.flash('error_msg', 'Service not found or unavailable');
            return res.redirect('/');
        }

        const service = await Service.findById(req.params.id)
            .populate('business')
            .lean();

        if (!service || service.status !== 'active' || !service.business || service.business.status !== 'active') {
            req.flash('error_msg', 'Service not found or unavailable');
            return res.redirect('/');
        }

        // Run independent lookups in parallel for swift response
        const [reviews, relatedServices, rawOperators, activeQueueOrder, existingCart] = await Promise.all([
            Review.find({ service: service._id, status: 'active' })
                .populate('user', 'name')
                .populate('order', '_id')
                .sort({ createdAt: -1 })
                .lean(),
            Service.find({
                business: service.business._id,
                status: 'active',
                _id: { $ne: service._id }
            })
                .limit(4)
                .lean(),
            Operator.find({
                business: service.business._id,
                status: 'active',
                services: service._id
            })
                .populate('user', 'name')
                .lean(),
            req.user
                ? Order.findOne({
                    customer: req.user._id,
                    status: { $in: ['pending', 'processing'] },
                    'items.service': service._id
                })
                    .populate({ path: 'operator', populate: { path: 'user', select: 'name' } })
                    .sort({ createdAt: -1 })
                    .lean()
                : Promise.resolve(null),
            req.user
                ? Cart.findOne({
                    user: req.user._id,
                    'items.service': service._id
                })
                    .select('items.service items.operator')
                    .lean()
                : Promise.resolve(null)
        ]);

        const avgRating = reviews.length > 0
            ? reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length
            : 0;

        // Batch-fetch operator queue counts + operator reviews (eliminates N+1 queries)
        const opIds = rawOperators.map(op => op._id);
        const [queueAgg, allOpReviews, customerQueuePosition] = await Promise.all([
            opIds.length > 0
                ? Order.aggregate([
                    { $match: { operator: { $in: opIds }, status: { $in: ['pending', 'processing'] } } },
                    { $group: { _id: '$operator', count: { $sum: 1 } } }
                ])
                : Promise.resolve([]),
            opIds.length > 0
                ? Review.find({
                    operator: { $in: opIds },
                    targetType: 'operator',
                    status: 'active'
                })
                    .populate('user', 'name')
                    .populate('order', '_id')
                    .sort({ createdAt: -1 })
                    .lean()
                : Promise.resolve([]),
            activeQueueOrder
                ? Order.countDocuments({
                    business: service.business._id,
                    ...(activeQueueOrder.operator ? { operator: activeQueueOrder.operator._id } : {}),
                    status: { $in: ['pending', 'processing'] },
                    createdAt: { $lte: activeQueueOrder.createdAt }
                })
                : Promise.resolve(0)
        ]);

        const queueMap = new Map();
        for (const row of queueAgg) {
            queueMap.set(row._id.toString(), row.count);
        }

        const opReviewsMap = new Map();
        for (const r of allOpReviews) {
            if (!r.operator) continue;
            const id = r.operator.toString();
            const list = opReviewsMap.get(id) || [];
            list.push(r);
            opReviewsMap.set(id, list);
        }

        const operators = rawOperators.map(op => {
            const id = op._id.toString();
            const queueCount = queueMap.get(id) || 0;
            const opReviews = opReviewsMap.get(id) || [];
            const opRating = opReviews.length > 0
                ? opReviews.reduce((acc, r) => acc + r.rating, 0) / opReviews.length
                : 0;

            return {
                _id: op._id,
                name: op.user ? op.user.name : 'Assigned Operator',
                rating: opRating,
                reviews: opReviews,
                queueLength: queueCount,
                estWaitTime: queueCount * (service.duration || 30),
                isAvailable: queueCount === 0
            };
        });

        const activeQueueInfo = activeQueueOrder
            ? {
                orderId: activeQueueOrder._id,
                shortId: activeQueueOrder._id.toString().slice(-6).toUpperCase(),
                status: activeQueueOrder.status,
                operatorName: activeQueueOrder.operator && activeQueueOrder.operator.user
                    ? activeQueueOrder.operator.user.name
                    : 'Auto-Assigned',
                position: Math.max(1, customerQueuePosition),
                estWait: Math.max(0, customerQueuePosition - 1) * (service.duration || 30)
            }
            : null;

        res.render('services/show', {
            title: service.name,
            user: req.user,
            service,
            reviews,
            avgRating,
            relatedServices,
            operators,
            activeQueueInfo,
            isInCart: Boolean(existingCart)
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};
