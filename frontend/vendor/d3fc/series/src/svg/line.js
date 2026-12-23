import {dataJoin, isTransition} from '../../../data-join/index.js';
import {line as lineShape} from 'd3-shape';
import {select} from 'd3-selection';
import {rebind, exclude, rebindAll} from '../../../rebind/index.js';
import xyBase from '../xyBase';
import colors from '../colors';

export default () => {
    const base = xyBase();

    const lineData = lineShape()
        .x((d, i) => base.values(d, i).transposedX)
        .y((d, i) => base.values(d, i).transposedY);

    const join = dataJoin('path', 'line');

    const line = (selection) => {

        if (isTransition(selection)) {
            join.transition(selection);
        }

        lineData.defined(base.defined());

        selection.each((data, index, group) => {
            const path = join(select(group[index]), [data]);

            path.enter()
              .attr('fill', 'none')
              .attr('stroke', colors.black);

            path.attr('d', lineData);

            base.decorate()(path, data, index);
        });
    };

    rebindAll(line, base, exclude('baseValue', 'bandwidth', 'align'));
    rebind(line, join, 'key');
    rebind(line, lineData, 'curve');

    return line;
};
