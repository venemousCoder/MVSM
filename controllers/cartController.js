const mongoose = require('mongoose');
const Cart = require('../models/Cart');
const Product = require('../models/Product');
const Service = require('../models/Service');
const Operator = require('../models/Operator');
const Order = require('../models/Order');

function wantsJson(req) {
    return (
        req.xhr ||
        req.get('X-Requested-With') === 'XMLHttpRequest' ||
        (req.get('Accept') || '').includes('application/json')
    );
}

// @desc    Get Cart Page
// @route   GET /cart
exports.getCart = async (req, res) => {
    try {
        let cart = await Cart.findOne({ user: req.user._id })
            .populate('items.product')
            .populate('items.service')
            .populate({ path: 'items.operator', populate: { path: 'user', select: 'name' } });

        if (!cart) {
            cart = { items: [], totalPrice: 0 };
        }

        res.render('cart/index', {
            title: 'My Cart',
            user: req.user,
            cart: cart
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

// @desc    Add Item to Cart
// @route   POST /cart/add
exports.addToCart = async (req, res) => {
    const isJson = wantsJson(req);
    const referer = req.get('Referer');
    const redirectBack = referer && referer.includes('/cart') ? '/cart' : (referer || '/');

    try {
        const { itemId, itemType, quantity, operatorId } = req.body;

        if ((itemType !== 'product' && itemType !== 'service') || !mongoose.Types.ObjectId.isValid(itemId)) {
            const msg = 'Invalid item selected.';
            if (isJson) return res.status(400).json({ success: false, message: msg });
            req.flash('error_msg', msg);
            return res.redirect(redirectBack);
        }

        const parsedQty = parseInt(quantity, 10);
        const qty = Number.isFinite(parsedQty) && parsedQty >= 1 ? parsedQty : 1;

        const cleanOperatorId =
            itemType === 'service' && operatorId && mongoose.Types.ObjectId.isValid(operatorId)
                ? operatorId
                : null;

        // Fetch item + cart (+ active queue & operator check for services) in parallel
        const [item, existingCart, activeQueueOrder, validOperator] = await Promise.all([
            itemType === 'product'
                ? Product.findById(itemId).select('name price stock status business').lean()
                : Service.findById(itemId).select('name price duration status business').lean(),
            Cart.findOne({ user: req.user._id }),
            itemType === 'service'
                ? Order.findOne({
                    customer: req.user._id,
                    status: { $in: ['pending', 'processing'] },
                    'items.service': itemId
                })
                    .select('_id status')
                    .lean()
                : Promise.resolve(null),
            cleanOperatorId
                ? Operator.findOne({ _id: cleanOperatorId, status: 'active' }).select('_id business').lean()
                : Promise.resolve(null)
        ]);

        if (!item || item.status !== 'active') {
            const msg = 'Item not found or currently unavailable.';
            if (isJson) return res.status(404).json({ success: false, message: msg });
            req.flash('error_msg', msg);
            return res.redirect(redirectBack);
        }

        // Prevent duplicate service booking if customer is already in the active queue
        if (itemType === 'service' && activeQueueOrder) {
            const shortId = activeQueueOrder._id.toString().slice(-6).toUpperCase();
            const msg = `You are already in the active queue for this service (Order #${shortId}).`;
            if (isJson) {
                return res.status(409).json({
                    success: false,
                    alreadyInQueue: true,
                    orderId: activeQueueOrder._id,
                    confirmationUrl: `/services/confirmation/${activeQueueOrder._id}`,
                    message: msg
                });
            }
            req.flash('error_msg', msg);
            return res.redirect(redirectBack);
        }

        // Validate product stock
        if (itemType === 'product' && item.stock <= 0) {
            const msg = 'This product is currently out of stock.';
            if (isJson) return res.status(400).json({ success: false, message: msg });
            req.flash('error_msg', msg);
            return res.redirect(redirectBack);
        }

        // Validate operator belongs to the same business if provided
        let verifiedOperatorId = null;
        if (cleanOperatorId) {
            if (!validOperator || validOperator.business.toString() !== item.business.toString()) {
                const msg = 'Selected operator is no longer available for this service.';
                if (isJson) return res.status(400).json({ success: false, message: msg });
                req.flash('error_msg', msg);
                return res.redirect(redirectBack);
            }
            verifiedOperatorId = validOperator._id.toString();
        }

        let cart = existingCart;
        if (!cart) {
            cart = new Cart({
                user: req.user._id,
                items: []
            });
        }

        // Check if item already exists in cart (including operator check for services)
        const itemIndex = cart.items.findIndex(p => {
            if (itemType === 'product') return p.product && p.product.toString() === itemId;
            if (itemType === 'service') {
                const sameService = p.service && p.service.toString() === itemId;
                const sameOperator =
                    (p.operator && p.operator.toString() === verifiedOperatorId) ||
                    (!p.operator && !verifiedOperatorId);
                return sameService && sameOperator;
            }
            return false;
        });

        if (itemIndex > -1) {
            cart.items[itemIndex].quantity += qty;
            cart.items[itemIndex].price = item.price;
        } else {
            const cartItem = {
                itemType: itemType,
                quantity: qty,
                price: item.price,
                name: item.name
            };

            if (itemType === 'product') {
                cartItem.product = itemId;
            } else {
                cartItem.service = itemId;
                if (verifiedOperatorId) {
                    cartItem.operator = verifiedOperatorId;
                }
            }

            cart.items.push(cartItem);
        }

        await cart.save();

        const successMsg = itemType === 'service'
            ? `${item.name} added to your cart.`
            : 'Item added to cart';

        if (isJson) {
            return res.json({
                success: true,
                message: successMsg,
                cartItemCount: cart.items.reduce((sum, i) => sum + i.quantity, 0),
                cartUrl: '/cart'
            });
        }

        req.flash('success_msg', successMsg);
        return res.redirect(redirectBack);

    } catch (err) {
        console.error(err);
        if (isJson) return res.status(500).json({ success: false, message: 'Could not add item to cart.' });
        res.render('error/500');
    }
};

// @desc    Update Cart Item Quantity
// @route   POST /cart/update
exports.updateCartItem = async (req, res) => {
    try {
        const { cartItemId, qty } = req.body;
        const newQty = parseInt(qty, 10);

        if (!Number.isFinite(newQty) || newQty < 1) {
            req.flash('error_msg', 'Quantity must be at least 1');
            return res.redirect('/cart');
        }

        const cart = await Cart.findOne({ user: req.user._id });
        if (!cart) return res.redirect('/cart');

        const item = cart.items.id(cartItemId);
        if (item) {
            item.quantity = newQty;
            await cart.save();
            req.flash('success_msg', 'Cart updated');
        }

        res.redirect('/cart');

    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

// @desc    Remove Item from Cart
// @route   POST /cart/remove
exports.removeFromCart = async (req, res) => {
    try {
        const { cartItemId } = req.body;

        const cart = await Cart.findOne({ user: req.user._id });
        if (!cart) return res.redirect('/cart');

        cart.items = cart.items.filter(item => item._id.toString() !== cartItemId);

        await cart.save();
        req.flash('success_msg', 'Item removed');
        res.redirect('/cart');

    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};
