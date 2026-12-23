import ohlcBase from './ohlcBase';
import { webglSeriesCandlestick } from '../../../webgl/index.js';

export default () => ohlcBase(webglSeriesCandlestick());
