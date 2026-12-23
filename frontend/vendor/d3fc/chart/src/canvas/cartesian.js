import cartesianBase from '../cartesianBase';
import { seriesCanvasLine } from '../../../series/index.js';

export default cartesianBase(
    (cartesian, plotArea) => cartesian.canvasPlotArea(plotArea),
    seriesCanvasLine
);
