import express from 'express';
import { nearListings } from '../../services/user/near-listings.js';

const router = express.Router();

/**
 * GET /near-listings?type=pg|coworking&lat=&lng=&km=4&limit=24&page=1&city=<PG city name | workspace city id>&name=<area name>
 * The listings nearest to a point, plus those whose address names the area (`on_area: true`, listed first).
 */
router.get('/near-listings', async (req, res, next) => {
    try {
        const result = await nearListings(req.query);
        res.status(200).json({ message: 'Nearby listings', ...result });
    } catch (error) {
        if (error?.code === 400) return res.status(400).json({ message: error.message });
        next(error);
    }
});

export default router;
