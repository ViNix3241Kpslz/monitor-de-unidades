'use strict';
/* Composi??o dos relat?rios. Cada consulta vive em seu pr?prio m?dulo. */

const { createDailyReport } = require('./daily');
const { createOutageReport } = require('./outage');
const { createIncidentsReport } = require('./incidents');
const { createHistoryReport } = require('./history');

function createReports(options) {
  return {
    dailyReport: createDailyReport(options.db),
    outageReport: createOutageReport(options),
    incidentsReport: createIncidentsReport(options.db),
    historyReport: createHistoryReport(options.db),
  };
}

module.exports = { createReports };
