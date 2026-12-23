import ohlcBase from './ohlcBase';
import { shapeOhlc } from '../../../shape/index.js';

export default () => ohlcBase(shapeOhlc(), 'ohlc');
