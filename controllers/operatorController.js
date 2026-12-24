const Operator = require('../models/Operator');
const Activity = require('../models/Activity');
const Order = require('../models/Order');
const Chat = require('../models/Chat');
const Review = require('../models/Review');
const notificationController = require('./notificationController');

const ALLOWED_ORDER_STATUSES = new Set(['processing', 'completed', 'cancelled']);

// @desc    Operator Dashboard
// @route   GET /operator/dashboard
exports.getDashboard = async (req, res) => {
    try {
        const operators = await Operator.find({ user: req.user._id })
            .populate('business')
            .populate('services');

        if (!operators || operators.length === 0) {
            req.flash('error_msg', 'Operator profile not found.');
            return res.redirect('/');
        }

        const operator = operators[0];
        const operatorIds = operators.map(op => op._id);
        const businessIds = operators.filter(op => op.business).map(op => op.business._id);

        const [
            recentActivities,
            queueCount,
            completedCount,
            pendingChats,
            internalChats,
            operatorReviews
        ] = await Promise.all([
            Activity.find({ business: { $in: businessIds } })
                .populate('business', 'name')
                .sort({ createdAt: -1 })
                .limit(6)
                .lean(),
            Order.countDocuments({
                operator: { $in: operatorIds },
                status: { $in: ['pending', 'processing'] }
            }),
            Order.countDocuments({
                operator: { $in: operatorIds },
                status: 'completed'
            }),
            Chat.find({
                operator: { $in: operatorIds },
                status: 'pending',
                type: { $ne: 'internal' }
            }).populate('customer', 'name createdAt role isActive').lean(),
            Chat.find({
                operator: { $in: operatorIds },
                type: 'internal',
                status: { $in: ['active', 'pending'] }
            }).populate('customer', 'name createdAt role isActive').populate('business', 'name').lean(),
            Review.find({
                operator: { $in: operatorIds },
                status: 'active'
            })
                .populate('user', 'name')
                .populate('business', 'name')
                .sort({ createdAt: -1 })
                .limit(6)
                .lean()
        ]);

        const reviewCount = operatorReviews.length;
        const avgRating = reviewCount > 0
            ? (operatorReviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount).toFixed(1)
            : '0.0';

        res.render('operator/dashboard', {
            title: 'Operator Dashboard',
            user: req.user,
            operator,
            operators,
            recentActivities,
            queueCount,
            completedCount,
            pendingChats,
            internalChats,
            operatorReviews,
            reviewStats: { avgRating, reviewCount },
            layout: 'layouts/operator'
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

// @desc    Toggle Operator Availability Status
// @route   POST /operator/status
exports.toggleStatus = async (req, res) => {
    try {
        const { operatorId, status } = req.body;
        if (status !== 'active' && status !== 'inactive') {
            req.flash('error_msg', 'Invalid availability status.');
            return res.redirect('/operator/dashboard');
        }

        const query = { user: req.user._id };
        if (operatorId) query._id = operatorId;

        const operator = await Operator.findOne(query);
        if (!operator) {
            req.flash('error_msg', 'Operator profile not found.');
            return res.redirect('/operator/dashboard');
        }

        operator.status = status;
        await operator.save();

        req.flash('success_msg', `Availability updated to ${status === 'active' ? 'Available (Active)' : 'Offline (Inactive)'}.`);
        res.redirect('/operator/dashboard');
    } catch (err) {
        console.error(err);
        req.flash('error_msg', 'Could not update status.');
        res.redirect('/operator/dashboard');
    }
};

// @desc    Get Operator Queue (grouped by shop)
// @route   GET /operator/queue
exports.getQueue = async (req, res) => {
    try {
        const operators = await Operator.find({ user: req.user._id }).populate('business', 'name');
        if (!operators || operators.length === 0) {
            return res.redirect('/');
        }

        const operatorIds = operators.map(op => op._id);

        const [activeOrders, completedOrders] = await Promise.all([
            Order.find({
                operator: { $in: operatorIds },
                status: { $in: ['pending', 'processing'] }
            })
                .populate('business', 'name')
                .populate('customer', 'name email createdAt role isActive')
                .populate('items.service', 'name duration')
                .sort({ createdAt: 1 }),
            Order.find({
                operator: { $in: operatorIds },
                status: { $in: ['completed', 'cancelled', 'refunded'] }
            })
                .populate('business', 'name')
                .populate('customer', 'name email createdAt role isActive')
                .populate('items.service', 'name')
                .sort({ createdAt: -1 })
                .limit(15)
        ]);

        // Group active orders by shop
        const groupMap = new Map();
        for (const order of activeOrders) {
            const bizId = order.business ? order.business._id.toString() : 'unknown';
            const bizName = order.business ? order.business.name : 'Unknown Shop';
            if (!groupMap.has(bizId)) {
                groupMap.set(bizId, { businessId: bizId, businessName: bizName, orders: [] });
            }
            groupMap.get(bizId).orders.push(order);
        }
        const groupedActiveOrders = Array.from(groupMap.values());

        res.render('operator/queue', {
            title: 'Queue Management',
            user: req.user,
            activeOrders,
            groupedActiveOrders,
            completedOrders,
            layout: 'layouts/operator'
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

// @desc    Update Order Status
// @route   POST /operator/queue/:id/status
exports.updateOrderStatus = async (req, res) => {
    try {
        const status = typeof req.body.status === 'string' ? req.body.status.trim().toLowerCase() : '';
        const orderId = req.params.id;

        if (!ALLOWED_ORDER_STATUSES.has(status)) {
            req.flash('error_msg', 'Invalid order status.');
            return res.redirect('/operator/queue');
        }

        const operators = await Operator.find({ user: req.user._id }).select('_id');
        if (!operators || operators.length === 0) return res.status(403).send('Unauthorized');
        const operatorIds = operators.map(op => op._id);

        const order = await Order.findOne({ _id: orderId, operator: { $in: operatorIds } });
        if (!order) {
            req.flash('error_msg', 'Order not found or not assigned to you');
            return res.redirect('/operator/queue');
        }

        order.status = status;
        if (status === 'completed') {
            order.completedAt = new Date();
        }
        order.history.push({
            action: 'status_change',
            status: status,
            note: `Status updated to ${status} by operator`,
            user: req.user._id
        });

        await order.save();

        await Activity.create({
            user: req.user._id,
            business: order.business,
            action: 'Order Status Updated',
            details: `Order #${order._id.toString().slice(-6).toUpperCase()} marked as ${status} by operator`,
            status: status === 'cancelled' ? 'warning' : 'success'
        });

        if (order.customer) {
            await notificationController.createNotification(
                order.customer,
                'Order Update',
                `Your order #${order._id.toString().slice(-6).toUpperCase()} is now ${status}.`,
                'order',
                `/orders/${order._id}`
            );
        }

        req.flash('success_msg', `Order marked as ${status}`);
        res.redirect('/operator/queue');

    } catch (err) {
        console.error(err);
        res.redirect('/operator/queue');
    }
};

// @desc    Get Single Order Details
// @route   GET /operator/queue/:id
exports.getOrderDetails = async (req, res) => {
    try {
        const orderId = req.params.id;
        const operators = await Operator.find({ user: req.user._id }).select('_id');
        if (!operators || operators.length === 0) {
            return res.redirect('/');
        }

        const operatorIds = operators.map(op => op._id);

        const order = await Order.findOne({
            _id: orderId,
            operator: { $in: operatorIds }
        })
            .populate('customer', 'name email phone createdAt role isActive')
            .populate('items.service')
            .populate('business');

        if (!order) {
            req.flash('error_msg', 'Order not found');
            return res.redirect('/operator/queue');
        }

        res.render('operator/show', {
            title: `Order #${order._id.toString().slice(-6).toUpperCase()}`,
            user: req.user,
            order,
            layout: 'layouts/operator'
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};
