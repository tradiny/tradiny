import ohlcBase from './ohlcBase';
import { webglSeriesOhlc } from '../../../webgl/index.js';

export default () => ohlcBase(webglSeriesOhlc());
