const Business = require('../models/Business');
const Product = require('../models/Product');
const Service = require('../models/Service');
const Operator = require('../models/Operator');
const Review = require('../models/Review');

exports.getHomePage = async (req, res) => {
    try {
        // Fetch Featured Businesses (e.g., limit 4)
        const businesses = await Business.find({ status: 'active' })
            .sort({ createdAt: -1 })
            .limit(4);

        // Fetch Latest Products (e.g., limit 8)
        let products = await Product.find({ status: 'active' })
            .sort({ createdAt: -1 })
            .limit(20)
            .populate('business');
        
        products = products.filter(p => p.business && p.business.status === 'active').slice(0, 8);

        // Fetch Popular Services (e.g., limit 8)
        let services = await Service.find({ status: 'active' })
            .sort({ createdAt: -1 })
            .limit(20)
            .populate('business');
        
        services = services.filter(s => s.business && s.business.status === 'active').slice(0, 8);

        res.render('pages/home', {
            title: 'Home',
            user: req.user,
            businesses,
            products,
            services
        });
    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};

const ALLOWED_TYPES = new Set(['all', 'product', 'service']);
const ALLOWED_SORTS = new Set(['relevance', 'price_asc', 'price_desc', 'rating_desc', 'newest']);
const PAGE_LIMIT = 12;

function toSafeString(value, maxLen = 100) {
    if (typeof value !== 'string') return '';
    return value.trim().slice(0, maxLen);
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseNonNegativeNumber(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return null;
    return num;
}

function parsePositiveInt(value, fallback = 1) {
    if (typeof value !== 'string' && typeof value !== 'number') return fallback;
    const num = parseInt(String(value), 10);
    if (!Number.isFinite(num) || num < 1) return fallback;
    return num;
}

function aggregateRatings(reviews, keyField) {
    const map = new Map();
    for (const r of reviews) {
        const key = r[keyField] ? r[keyField].toString() : null;
        if (!key) continue;
        const entry = map.get(key) || { sum: 0, count: 0 };
        entry.sum += r.rating;
        entry.count += 1;
        map.set(key, entry);
    }
    return map;
}

exports.search = async (req, res) => {
    try {
        const q = toSafeString(req.query.q, 100);
        const category = toSafeString(req.query.category, 60);
        const rawType = toSafeString(req.query.type, 20).toLowerCase();
        const type = ALLOWED_TYPES.has(rawType) ? rawType : 'all';
        const rawSort = toSafeString(req.query.sort, 20).toLowerCase();
        const sort = ALLOWED_SORTS.has(rawSort) ? rawSort : 'relevance';
        const location = toSafeString(req.query.location, 100);
        const availability = toSafeString(req.query.availability, 10) === '1' || req.query.availability === 'true';
        const requestedPage = parsePositiveInt(req.query.page, 1);

        let minPriceNum = parseNonNegativeNumber(req.query.minPrice);
        let maxPriceNum = parseNonNegativeNumber(req.query.maxPrice);
        let priceRangeSwapped = false;
        if (minPriceNum !== null && maxPriceNum !== null && minPriceNum > maxPriceNum) {
            const tmp = minPriceNum;
            minPriceNum = maxPriceNum;
            maxPriceNum = tmp;
            priceRangeSwapped = true;
        }

        const rawMinRating = parseNonNegativeNumber(req.query.minRating);
        const minRatingNum = rawMinRating !== null && rawMinRating <= 5 ? rawMinRating : 0;

        const searchRegex = q ? new RegExp(escapeRegex(q), 'i') : null;
        const locationRegex = location ? new RegExp(escapeRegex(location), 'i') : null;
        const categoryRegex = category ? new RegExp(`^${escapeRegex(category)}$`, 'i') : null;

        // Honor explicit type strictly; do not let category override 'product' or 'service'
        const showProducts = type === 'product' || type === 'all';
        const showServices = type === 'service' || type === 'all';

        let allProducts = [];
        let allServiceBusinesses = [];

        // --- 1. SEARCH PRODUCTS ---
        if (showProducts) {
            const productQuery = { status: 'active' };

            if (searchRegex) {
                const matchingRetailBusinesses = await Business.find({
                    type: 'retail',
                    status: 'active',
                    $or: [
                        { name: searchRegex },
                        { description: searchRegex },
                        { category: searchRegex }
                    ]
                }).select('_id').lean();

                const retailBusinessIds = matchingRetailBusinesses.map(b => b._id);

                productQuery.$or = [
                    { name: searchRegex },
                    { description: searchRegex },
                    { tags: searchRegex },
                    { category: searchRegex },
                    { business: { $in: retailBusinessIds } }
                ];
            }

            if (minPriceNum !== null || maxPriceNum !== null) {
                productQuery.price = {};
                if (minPriceNum !== null) productQuery.price.$gte = minPriceNum;
                if (maxPriceNum !== null) productQuery.price.$lte = maxPriceNum;
            }

            if (availability) {
                productQuery.stock = { $gt: 0 };
            }

            let foundProducts = await Product.find(productQuery).populate('business').lean();

            // Active business only
            foundProducts = foundProducts.filter(p => p.business && p.business.status === 'active');

            // Apply category filter consistently (check product.category or business.category)
            if (categoryRegex && category.toLowerCase() !== 'services') {
                if (category.toLowerCase() === 'retail') {
                    foundProducts = foundProducts.filter(
                        p => p.business.type === 'retail' || (typeof p.category === 'string' && categoryRegex.test(p.category))
                    );
                } else {
                    foundProducts = foundProducts.filter(
                        p =>
                            (typeof p.category === 'string' && categoryRegex.test(p.category)) ||
                            (typeof p.business.category === 'string' && categoryRegex.test(p.business.category))
                    );
                }
            } else if (category.toLowerCase() === 'services' && type === 'all') {
                // When type is 'all' and user explicitly picked the broad 'Services' category, omit retail products
                foundProducts = [];
            }

            // Location Filter (safe string guard on business address)
            if (locationRegex) {
                foundProducts = foundProducts.filter(
                    p => typeof p.business.address === 'string' && p.business.address.trim() && locationRegex.test(p.business.address)
                );
            }

            // Batch-fetch reviews (no N+1)
            const productIds = foundProducts.map(p => p._id);
            const productReviews = productIds.length > 0
                ? await Review.find({ product: { $in: productIds }, status: 'active' }).select('product rating').lean()
                : [];
            const productRatingMap = aggregateRatings(productReviews, 'product');

            allProducts = foundProducts.map(p => {
                const stats = productRatingMap.get(p._id.toString()) || { sum: 0, count: 0 };
                const avg = stats.count > 0 ? stats.sum / stats.count : 0;
                return {
                    ...p,
                    rating: avg,
                    reviewCount: stats.count
                };
            });

            if (minRatingNum > 0) {
                allProducts = allProducts.filter(p => p.rating >= minRatingNum);
            }

            // Sort products
            const lowerQ = q.toLowerCase();
            allProducts.sort((a, b) => {
                if (sort === 'price_asc') return a.price - b.price;
                if (sort === 'price_desc') return b.price - a.price;
                if (sort === 'rating_desc') return b.rating - a.rating || b.reviewCount - a.reviewCount;
                if (sort === 'newest') return new Date(b.createdAt) - new Date(a.createdAt);
                // relevance: name prefix match > name contains > rating > newest
                if (lowerQ) {
                    const aName = (a.name || '').toLowerCase();
                    const bName = (b.name || '').toLowerCase();
                    const aScore = aName.startsWith(lowerQ) ? 2 : (aName.includes(lowerQ) ? 1 : 0);
                    const bScore = bName.startsWith(lowerQ) ? 2 : (bName.includes(lowerQ) ? 1 : 0);
                    if (bScore !== aScore) return bScore - aScore;
                }
                if (b.rating !== a.rating) return b.rating - a.rating;
                return new Date(b.createdAt) - new Date(a.createdAt);
            });
        }

        // --- 2. SEARCH SERVICE BUSINESSES ---
        if (showServices) {
            const businessQuery = {
                type: 'service',
                status: 'active'
            };

            if (categoryRegex && category.toLowerCase() !== 'services' && category.toLowerCase() !== 'retail') {
                businessQuery.category = categoryRegex;
            }

            if (searchRegex) {
                businessQuery.$or = [
                    { name: searchRegex },
                    { description: searchRegex },
                    { category: searchRegex }
                ];
            }

            if (locationRegex) {
                businessQuery.address = locationRegex;
            }

            let skipServicesForRetail = category.toLowerCase() === 'retail' && type === 'all';

            if (!skipServicesForRetail) {
                const matchingBusinesses = await Business.find(businessQuery).select('_id').lean();
                const businessIdSet = new Set(matchingBusinesses.map(b => b._id.toString()));

                // Also find businesses whose active services match the text query
                if (searchRegex) {
                    const matchingServices = await Service.find({
                        status: 'active',
                        $or: [
                            { name: searchRegex },
                            { description: searchRegex },
                            { tags: searchRegex }
                        ]
                    }).select('business').lean();

                    for (const s of matchingServices) {
                        if (s.business) {
                            businessIdSet.add(s.business.toString());
                        }
                    }
                }

                const uniqueBusinessIds = Array.from(businessIdSet);
                let finalBusinesses = uniqueBusinessIds.length > 0
                    ? await Business.find({ _id: { $in: uniqueBusinessIds }, status: 'active', type: 'service' }).lean()
                    : [];

                // Apply category filter consistently to businesses added via service text match
                if (categoryRegex && category.toLowerCase() !== 'services') {
                    finalBusinesses = finalBusinesses.filter(
                        b => typeof b.category === 'string' && categoryRegex.test(b.category)
                    );
                }

                // Location filter with safe string guard
                if (locationRegex) {
                    finalBusinesses = finalBusinesses.filter(
                        b => typeof b.address === 'string' && b.address.trim() && locationRegex.test(b.address)
                    );
                }

                const bizIds = finalBusinesses.map(b => b._id);

                // Batch-fetch active operators, active services, and active reviews (NO N+1!)
                const [activeOperators, activeServices, bizReviews] = bizIds.length > 0
                    ? await Promise.all([
                        Operator.find({ business: { $in: bizIds }, status: 'active' }).select('business').lean(),
                        Service.find({ business: { $in: bizIds }, status: 'active' }).select('business name price').lean(),
                        Review.find({ business: { $in: bizIds }, status: 'active' }).select('business rating').lean()
                    ])
                    : [[], [], []];

                const opCountMap = new Map();
                for (const op of activeOperators) {
                    if (!op.business) continue;
                    const id = op.business.toString();
                    opCountMap.set(id, (opCountMap.get(id) || 0) + 1);
                }

                const serviceNamesMap = new Map();
                const serviceMinPriceMap = new Map();
                for (const svc of activeServices) {
                    if (!svc.business) continue;
                    const id = svc.business.toString();
                    const list = serviceNamesMap.get(id) || [];
                    if (list.length < 3) list.push(svc.name);
                    serviceNamesMap.set(id, list);

                    if (Number.isFinite(svc.price)) {
                        const prev = serviceMinPriceMap.get(id);
                        if (prev === undefined || svc.price < prev) {
                            serviceMinPriceMap.set(id, svc.price);
                        }
                    }
                }

                const bizRatingMap = aggregateRatings(bizReviews, 'business');

                allServiceBusinesses = finalBusinesses
                    .map(b => {
                        const id = b._id.toString();
                        const opCount = opCountMap.get(id) || 0;
                        if (availability && opCount === 0) return null;

                        const names = serviceNamesMap.get(id) || [];
                        const stats = bizRatingMap.get(id) || { sum: 0, count: 0 };
                        const avg = stats.count > 0 ? stats.sum / stats.count : 0;

                        return {
                            ...b,
                            operatorCount: opCount,
                            serviceList: names.join(' • '),
                            minServicePrice: serviceMinPriceMap.get(id) ?? null,
                            rating: avg,
                            reviewCount: stats.count
                        };
                    })
                    .filter(b => b !== null && b.rating >= minRatingNum);

                // Sort service businesses
                const lowerQ = q.toLowerCase();
                allServiceBusinesses.sort((a, b) => {
                    if (sort === 'rating_desc') return b.rating - a.rating || b.reviewCount - a.reviewCount;
                    if (sort === 'newest') return new Date(b.createdAt) - new Date(a.createdAt);
                    if (sort === 'price_asc') {
                        return (a.minServicePrice ?? Infinity) - (b.minServicePrice ?? Infinity);
                    }
                    if (sort === 'price_desc') {
                        return (b.minServicePrice ?? -1) - (a.minServicePrice ?? -1);
                    }
                    if (lowerQ) {
                        const aName = (a.name || '').toLowerCase();
                        const bName = (b.name || '').toLowerCase();
                        const aScore = aName.startsWith(lowerQ) ? 2 : (aName.includes(lowerQ) ? 1 : 0);
                        const bScore = bName.startsWith(lowerQ) ? 2 : (bName.includes(lowerQ) ? 1 : 0);
                        if (bScore !== aScore) return bScore - aScore;
                    }
                    if (b.rating !== a.rating) return b.rating - a.rating;
                    return new Date(b.createdAt) - new Date(a.createdAt);
                });
            }
        }

        // Pagination
        const totalProducts = allProducts.length;
        const totalServices = allServiceBusinesses.length;
        const totalProductsPages = Math.max(1, Math.ceil(totalProducts / PAGE_LIMIT));
        const totalServicesPages = Math.max(1, Math.ceil(totalServices / PAGE_LIMIT));
        const totalPages = Math.max(totalProductsPages, totalServicesPages);
        const page = Math.min(requestedPage, totalPages);
        const startIdx = (page - 1) * PAGE_LIMIT;

        const products = allProducts.slice(startIdx, startIdx + PAGE_LIMIT);
        const serviceBusinesses = allServiceBusinesses.slice(startIdx, startIdx + PAGE_LIMIT);

        res.render('pages/search', {
            title: 'Search Results',
            user: req.user,
            query: q,
            products,
            serviceBusinesses,
            totalProducts,
            totalServices,
            sort,
            priceRangeSwapped,
            pagination: {
                page,
                limit: PAGE_LIMIT,
                totalProductsPages,
                totalServicesPages,
                totalPages,
                hasPrev: page > 1,
                hasNext: page < totalPages
            },
            filters: {
                category,
                type,
                minPrice: minPriceNum !== null ? String(minPriceNum) : '',
                maxPrice: maxPriceNum !== null ? String(maxPriceNum) : '',
                minRating: minRatingNum > 0 ? String(minRatingNum) : '',
                location,
                availability: availability ? '1' : ''
            }
        });

    } catch (err) {
        console.error(err);
        res.render('error/500');
    }
};
