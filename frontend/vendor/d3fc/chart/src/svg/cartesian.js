import cartesianBase from '../cartesianBase';
import { seriesSvgLine } from '../../../series/index.js';

export default cartesianBase(
    (cartesian, plotArea) => cartesian.svgPlotArea(plotArea),
    seriesSvgLine
);
