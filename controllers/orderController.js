const Cart = require('../models/Cart');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Service = require('../models/Service');
const User = require('../models/User');
const paystack = require('../utils/paystack');

// @desc    Show Checkout Page
// @route   GET /checkout
exports.getCheckout = async (req, res) => {
    try {
        const cart = await Cart.findOne({ user: req.user._id })
            .populate('items.product')
            .populate('items.service');

        if (!cart || cart.items.length === 0) {
            req.flash('error_msg', 'Your cart is empty');
            return res.redirect('/cart');
        }

        res.render('checkout/index', {
            title: 'Checkout',
            user: req.user,
            cart
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

// @desc    Process Checkout
// @route   POST /checkout
exports.postCheckout = async (req, res) => {
    try {
        const { address, phone, paymentMethod } = req.body;
        
        // Validation
        if (!address || !phone) {
             req.flash('error_msg', 'Please provide delivery address and phone number');
             return res.redirect('/checkout');
        }

        const cart = await Cart.findOne({ user: req.user._id })
            .populate({
                path: 'items.product',
                select: 'business price name stock' 
            })
            .populate({
                path: 'items.service',
                select: 'business price name'
            });

        if (!cart || cart.items.length === 0) {
            req.flash('error_msg', 'Cart is empty');
            return res.redirect('/cart');
        }

        // Group items by Business
        const ordersByBusiness = {};
        let grandTotal = 0;

        for (const item of cart.items) {
            let businessId;
            let realItem;

            if (item.itemType === 'product' && item.product) {
                businessId = item.product.business.toString();
                realItem = item.product;
            } else if (item.itemType === 'service' && item.service) {
                businessId = item.service.business.toString();
                realItem = item.service;
            } else {
                continue; // Skip invalid items
            }

            if (!ordersByBusiness[businessId]) {
                ordersByBusiness[businessId] = {
                    items: [],
                    total: 0,
                    operator: null
                };
            }

            if (item.itemType === 'service' && item.operator && !ordersByBusiness[businessId].operator) {
                ordersByBusiness[businessId].operator = item.operator;
            }

            ordersByBusiness[businessId].items.push({
                product: item.itemType === 'product' ? item.product._id : undefined,
                service: item.itemType === 'service' ? item.service._id : undefined,
                name: realItem.name,
                quantity: item.quantity,
                price: item.price
            });

            ordersByBusiness[businessId].total += (item.price * item.quantity);
            grandTotal += (item.price * item.quantity);

            // Optional: Stock check/update could happen here
            if (item.itemType === 'product' && item.product) {
                // Update stock (simple decrement)
                 await Product.findByIdAndUpdate(item.product._id, { 
                     $inc: { stock: -item.quantity } 
                 });
            }
        }

        const paymentReference = 'MVSM_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
        const { getActiveCurrency } = require('../utils/currency');
        const activeCurrency = await getActiveCurrency();

        // Create Orders
        const orderPromises = Object.keys(ordersByBusiness).map(async (businessId) => {
            const orderData = ordersByBusiness[businessId];
            const newOrder = new Order({
                business: businessId,
                customer: req.user._id,
                customerName: req.user.name,
                customerEmail: req.user.email,
                operator: orderData.operator || undefined,
                items: orderData.items,
                totalAmount: orderData.total,
                currency: activeCurrency,
                status: 'pending',
                paymentMethod: paymentMethod || 'cod',
                paymentStatus: 'pending',
                paymentReference: paymentReference,
                history: [{
                    action: 'created',
                    status: 'pending',
                    note: `Order placed. Address: ${address}, Phone: ${phone}. Payment: ${paymentMethod}`,
                    user: req.user._id
                }]
                // In a real app, store shipping address separately in the order
            });
            return newOrder.save();
        });

        await Promise.all(orderPromises);

        // Clear Cart
        cart.items = [];
        await cart.save();

        if (paymentMethod === 'paystack') {
            const callbackUrl = `${req.protocol}://${req.get('host')}/checkout/verify`;
            const paymentData = {
                email: req.user.email,
                amount: Math.round(grandTotal * 100), // Paystack expects amount in kobo
                reference: paymentReference,
                callback_url: callbackUrl,
                metadata: {
                    cancel_action: `${req.protocol}://${req.get('host')}/cart`
                }
            };

            try {
                const response = await paystack.initializePayment(paymentData);
                if (response.status && response.data.authorization_url) {
                    return res.redirect(response.data.authorization_url);
                } else {
                    req.flash('error_msg', 'Paystack initialization failed');
                    return res.redirect('/checkout');
                }
            } catch (err) {
                console.error('Paystack Init Error:', err);
                req.flash('error_msg', 'Payment initialization failed. Please try again.');
                return res.redirect('/checkout');
            }
        }

        res.render('checkout/success', {
            title: 'Order Placed',
            user: req.user
        });

    } catch (err) {
        console.error(err);
        req.flash('error_msg', 'An error occurred during checkout');
        res.redirect('/checkout');
    }
};

// @desc    Verify Paystack Payment
// @route   GET /checkout/verify
exports.verifyPayment = async (req, res) => {
    try {
        const { reference, trxref } = req.query;
        const ref = reference || trxref;

        if (!ref) {
            req.flash('error_msg', 'No payment reference provided');
            return res.redirect('/cart');
        }

        const response = await paystack.verifyPayment(ref);

        if (response.status && response.data.status === 'success') {
            // Update orders
            await Order.updateMany(
                { paymentReference: ref },
                { 
                    paymentStatus: 'paid',
                    $push: {
                        history: {
                            action: 'payment_verified',
                            status: 'paid',
                            note: `Payment verified via Paystack. Ref: ${ref}`,
                            user: req.user._id
                        }
                    }
                }
            );

            res.render('checkout/success', {
                title: 'Payment Successful',
                user: req.user
            });
        } else {
            req.flash('error_msg', 'Payment verification failed');
            res.redirect('/cart');
        }

    } catch (err) {
        console.error(err);
        req.flash('error_msg', 'Error verifying payment');
        res.redirect('/cart');
    }
};
