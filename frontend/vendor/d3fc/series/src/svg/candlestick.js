import ohlcBase from './ohlcBase';
import { shapeCandlestick } from '../../../shape/index.js';

export default () => ohlcBase(shapeCandlestick(), 'candlestick');
