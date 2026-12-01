// Alarm response guidance: the first pass of the master alarm database (ISA-18.2 rationalization).
// For every alarm code: why it happens, what it puts at risk, how fast to act, and what to do.
// Review with SIUT's estates, biomedical and clinical teams before go-live.

export interface AlarmGuide {
  cause: string;
  consequence: string;
  /** how fast someone must act */
  respond: string;
  steps: string[];
}

const fireAlarm = (what: string): AlarmGuide => ({
  cause: `${what} has crossed its fire threshold.`,
  consequence: "Possible fire. Smoke can reach neighbouring zones and the escape routes within minutes.",
  respond: "Immediately",
  steps: [
    "Send staff or check CCTV to confirm, and call Rescue 1122 if it is confirmed.",
    "Check the cause and effect finished: AHUs and exhaust fans stopped, Code Red to the zone, standby to the neighbours.",
    "Keep the zone's doors closed and start moving patients who cannot leave on their own.",
    "Silence sounders only once evacuation is under way; reset only when every detector has cleared.",
  ],
});
const preAlarm = (what: string): AlarmGuide => ({
  cause: `${what} is rising towards its fire threshold.`,
  consequence: "An early sign of fire, or steam, dust or aerosol near the detector.",
  respond: "Within 2 minutes",
  steps: [
    "Send someone to the room now.",
    "If there is smoke or fire, press the nearest call point to start the fire response.",
    "If it is steam or dust, write the cause in the incident notes.",
  ],
});
const fireFault = (what: string): AlarmGuide => ({
  cause: `The ${what} reports a fault: dirty chamber, wiring or address problem.`,
  consequence: "That spot has no fire detection until it is repaired.",
  respond: "Within 1 hour",
  steps: ["Raise a work order for the fire alarm contractor.", "Arrange a fire watch if patients occupy the area."],
});
const disabled = (what: string): AlarmGuide => ({
  cause: `The ${what} was disabled on purpose, usually for works or testing.`,
  consequence: "No fire detection at that point while it stays disabled.",
  respond: "Review every shift",
  steps: ["Check the reason and the expected end in the fire log.", "Re-enable it as soon as the work is finished."],
});
const breakerTrip: AlarmGuide = {
  cause: "Protection opened the breaker: overload, short circuit or earth fault.",
  consequence: "Everything downstream of the breaker has lost supply.",
  respond: "Immediately",
  steps: [
    "See what lost supply on the single-line diagram.",
    "Do not close the breaker again until the electrician has found the cause.",
    "Move critical loads to another supply where one exists.",
  ],
};
const maintenance = (what: string, risk: string): AlarmGuide => ({
  cause: `${what}.`,
  consequence: risk,
  respond: "Plan this week",
  steps: ["Raise a work order and book the visit.", "Close the work order when the job is done so the alarm clears."],
});

export const ALARM_GUIDE: Record<string, AlarmGuide> = {
  // ---- fire alarm
  "FA-101": fireAlarm("A smoke detector"),
  "FA-111": fireAlarm("A heat detector"),
  "FA-121": {
    cause: "Someone pressed a manual call point.",
    consequence: "A person has seen a fire or another emergency.",
    respond: "Immediately",
    steps: [
      "Send staff to the call point and the rooms around it.",
      "Treat it as a confirmed fire until proven otherwise; call Rescue 1122 if fire is seen.",
      "Reset the call point with its key once the area is safe, then reset the panel.",
    ],
  },
  "FA-102": preAlarm("A smoke detector reading"),
  "FA-112": preAlarm("A heat detector reading"),
  "FA-301": fireFault("smoke detector"),
  "FA-311": fireFault("heat detector"),
  "FA-321": fireFault("manual call point"),
  "FA-331": {
    cause: "A sounder circuit is open or shorted.",
    consequence: "People in that zone may not hear an evacuation alarm.",
    respond: "Within 30 minutes",
    steps: ["Raise an urgent work order for the fire contractor.", "Brief the zone's staff to evacuate by voice if the alarm sounds."],
  },
  "FA-401": disabled("smoke detector"),
  "FA-411": disabled("heat detector"),

  // ---- energy
  "SY-101": {
    cause: "The gateway's clock differs from the site time server by more than a second.",
    consequence: "Alarm and event times no longer line up with the PLCs and other systems: the sequence of events is unreliable.",
    respond: "This shift",
    steps: ["Ask IT to check the server's time service (NTP) and its time server.", "Note the offset in the shift log until it is fixed."],
  },
  "SY-102": {
    cause: "The time server named in BMS_NTP_SERVER has not answered for 10 minutes.",
    consequence: "The gateway's clock is no longer checked and may drift.",
    respond: "This shift",
    steps: ["Ask IT whether the time server is up and reachable from the BMS network (UDP port 123)."],
  },
  "SY-103": {
    cause: "The gateway takes more than a second to respond to its own work: too much load or a stuck task.",
    consequence: "Values, alarms and commands arrive late on every console.",
    respond: "Within 30 minutes",
    steps: ["Check the server's CPU and memory.", "If it persists, restart the gateway service out of hours; the watchdog restarts it if it stops answering."],
  },
  "SY-201": {
    cause: "The field driver process has stopped and could not be restarted.",
    consequence: "Plant values on every console stop updating and commands cannot reach the field: the BMS is blind.",
    respond: "Immediately",
    steps: ["Check the plant by other means (fire panel, local displays) until values return.", "Tell IT or the BMS contractor; the watchdog keeps trying to restart it.", "Check the field network and the driver configuration (data/field.json)."],
  },
  "SY-301": {
    cause: "The history database (PostgreSQL) has not accepted writes for 5 minutes.",
    consequence: "Trends and reports beyond the last 12 hours miss this period if the gateway restarts before the database is back; history waits in memory (several hours) meanwhile.",
    respond: "This shift",
    steps: ["Ask IT whether the database server is up and reachable from the gateway (BMS_PG_URL).", "Leave the gateway running: it writes what it holds as soon as the database answers."],
  },
  "EN-101": {
    cause: "The WAPDA 11 kV supply has failed.",
    consequence: "The building runs on its generators; loads off the essential supply drop for several seconds.",
    respond: "Immediately",
    steps: [
      "Check both gensets started, synchronised and took the load (on generator within about 12 s).",
      "Watch fuel and engine temperature; shed non-essential loads if only one genset is running.",
      "Report the outage to IESCO and write the complaint number in the incident notes.",
      "The load returns to WAPDA on its own once the supply has been stable.",
    ],
  },
  "EN-111": breakerTrip,
  "EN-121": breakerTrip,
  "EN-131": breakerTrip,
  "EN-141": {
    cause: "A genset failed to start or shut down on a fault.",
    consequence: "Less standby capacity: in an outage the building may not get full power.",
    respond: "Immediately",
    steps: ["Read the fault code on the genset controller.", "In an outage, shed non-essential loads to fit one genset.", "Call the genset service contractor."],
  },
  "EN-142": {
    cause: "Genset fuel is critically low.",
    consequence: "The genset will stop when the tank runs dry, cutting standby power.",
    respond: "Immediately",
    steps: ["Order an emergency fuel delivery.", "Estimate the hours left at the present load.", "Shed non-essential loads if the building is on generator."],
  },
  "EN-143": {
    cause: "Genset fuel is low.",
    consequence: "Less running time if WAPDA fails.",
    respond: "Today",
    steps: ["Order fuel.", "Check the tank for leaks if the level dropped faster than usual."],
  },
  "EN-201": {
    cause: "The feeder is above its rating, usually several large loads at once (CT, X-ray and lithotripter on SMDB-GF-RS).",
    consequence: "The feeder breaker may trip and cut every load on it, imaging included.",
    respond: "Within 5 minutes",
    steps: [
      "Ask the department to stagger the large loads.",
      "Switch off non-essential loads on this feeder.",
      "If it keeps happening, review the feeder's loads with the electrical engineer.",
    ],
  },
  "EN-202": {
    cause: "The feeder is above 90% of its rating.",
    consequence: "One more large load can overload it and trip the breaker.",
    respond: "Within 15 minutes",
    steps: ["See which loads are on the feeder now.", "Ask the department to stagger large loads."],
  },
  "EN-211": {
    cause: "The transformer is carrying more than its rated load.",
    consequence: "Overheating shortens its life and can trip the supply.",
    respond: "Within 15 minutes",
    steps: ["Shed non-essential loads.", "Watch the oil temperature."],
  },
  "EN-212": {
    cause: "Transformer oil temperature is high: heavy load, hot weather or a cooling problem.",
    consequence: "Protection may trip the transformer.",
    respond: "Within 15 minutes",
    steps: ["Reduce the load.", "Check the kiosk ventilation and the oil level."],
  },
  "EN-221": {
    cause: "Busbar voltage is low: a supply problem or a transfer under way.",
    consequence: "Motors run hot and sensitive equipment may reset.",
    respond: "Within 5 minutes",
    steps: ["Check the incoming supply and the transformer tap.", "During a transfer this clears by itself."],
  },
  "EN-222": {
    cause: "Busbar voltage is high.",
    consequence: "Electronic equipment and lamps are stressed.",
    respond: "Within 15 minutes",
    steps: ["Check the transformer tap and the power-factor bank stages."],
  },
  "EN-241": {
    cause: "A genset engine is running hot.",
    consequence: "The genset will shut down to protect itself.",
    respond: "Immediately",
    steps: ["Reduce its load.", "Check the radiator, coolant level and fan."],
  },
  "EN-251": {
    cause: "The UPS has lost its input supply and is running on battery.",
    consequence: "Critical loads run on battery and go dark when it runs out.",
    respond: "Within 5 minutes",
    steps: ["Check the UPS input supply and its feeder breaker.", "Note the battery runtime; prepare to move critical equipment.", "Call the UPS contractor if the input supply is healthy."],
  },
  "EN-252": {
    cause: "The UPS reports an internal fault.",
    consequence: "Critical loads may be unprotected or on bypass.",
    respond: "Within 15 minutes",
    steps: ["Check the UPS display.", "Call the UPS service contractor."],
  },
  "EN-301": {
    cause: "Power factor at the main incomer is low.",
    consequence: "WAPDA charges a power-factor penalty on the bill.",
    respond: "This shift",
    steps: ["Check the power-factor correction bank stages and fuses."],
  },
  "EN-321": {
    cause: "The 15-minute demand at the main incomer is close to this month's MDI target.",
    consequence: "A new monthly peak raises the MDI charge on the whole month's bill.",
    respond: "Within 15 minutes",
    steps: ["Stage non-essential loads: hold imaging runs that can wait; the waiting-area AHUs (AHU-01, AHU-02) can be set back.", "Keep dialysis, emergency, IT and medical gas loads untouched.", "Watch the demand fall back under 95 % before restoring loads."],
  },
  "EN-361": {
    cause: "At the present load the genset's day tank lasts under 4 hours (forecast from fuel level and burn rate).",
    consequence: "The genset stops when the fuel runs out; on a long outage the hospital loses standby power.",
    respond: "Within 1 hour",
    steps: ["Call the fuel supplier for a top-up now; give the litres needed.", "Check the bulk tank and the day-tank transfer pump.", "If the outage will outlast the fuel, plan load shedding with the duty engineer."],
  },
  "EN-501": {
    cause: "The feeder's load has been rising steadily and will reach 100 % within 15 minutes if the trend continues.",
    consequence: "The feeder breaker trips on overload, cutting every board it supplies.",
    respond: "Within 10 minutes",
    steps: ["Open the single-line diagram and see what is driving the load.", "Delay or move discretionary load on that feeder (imaging, HVAC stages).", "Clears by itself when the load stops rising."],
  },
  "EN-341": {
    cause: "A genset starting battery is low.",
    consequence: "The genset may fail to start in an outage.",
    respond: "Today",
    steps: ["Check the battery charger.", "Replace the battery if it no longer holds charge."],
  },
  "EN-351": {
    cause: "A solar inverter reports a fault.",
    consequence: "Less solar output; more is drawn from the grid.",
    respond: "This week",
    steps: ["Read the fault code on the inverter or the SolaX portal.", "Call the solar contractor."],
  },
  "EN-352": {
    cause: "A solar inverter stopped communicating.",
    consequence: "Solar output is unknown and may be lost.",
    respond: "This week",
    steps: ["Check the inverter's network link.", "Check the inverter is powered."],
  },
  "EN-441": maintenance("A genset's service is due", "Higher risk of a failed start; warranty conditions may lapse."),

  // ---- HVAC
  "HV-121": {
    cause: "The airborne-isolation room has been above −2.5 Pa against the corridor for 30 s: its exhaust is not keeping it negative.",
    consequence: "Air from the isolation room can reach the corridor and other patients (airborne infection).",
    respond: "Immediately",
    steps: ["Tell the nurse in charge: keep the door shut and staff in respirators.", "Check the exhaust fan (HV-122) and the door contact.", "If the pressure does not recover, move the patient to the other isolation room."],
  },
  "HV-122": {
    cause: "Exhaust fan EF-07, which keeps both isolation rooms negative, tripped.",
    consequence: "Without exhaust the isolation rooms lose their negative pressure within a minute.",
    respond: "Immediately",
    steps: ["Call the HVAC technician; reset the fan at its starter if it is safe to do so.", "Watch the room pressure (HV-121).", "Inform infection control."],
  },
  "HV-131": {
    cause: "A clinical room has been above its temperature band for 5 minutes.",
    consequence: "Patient comfort and drug and dialysate stability suffer; imaging equipment can shut down.",
    respond: "Within 15 minutes",
    steps: ["Open the AHU that supplies the room: running, supply air temperature and set point.", "Look for a condensing unit fault (HV-215) or an AHU not cooling (HV-213).", "Raise a work order if a unit is faulty."],
  },
  "HV-132": {
    cause: "A clinical room has been below its temperature band for 5 minutes.",
    consequence: "Patients on dialysis feel cold; condensation risk on equipment.",
    respond: "Within 30 minutes",
    steps: ["Check the set point of the AHU that supplies the room.", "Raise the set point; in the isolation rooms the CAV box reheat should hold the room."],
  },
  "HV-133": {
    cause: "Humidity in a clinical room has been above its band for 10 minutes.",
    consequence: "Mould and microbial growth risk; condensation on imaging equipment.",
    respond: "This shift",
    steps: ["Check that the room's AHU is running and cooling (the DX coil dries the supply air).", "Look for water leaks or open windows."],
  },
  "HV-134": {
    cause: "Humidity in a clinical room has been below its band for 10 minutes.",
    consequence: "Static discharge risk for equipment; dry air for patients.",
    respond: "This shift",
    steps: ["Check the AHU's fresh-air damper and the outdoor conditions.", "Tell the ward; no immediate risk to patients."],
  },
  "HV-201": {
    cause: "A technical room (IT, CCTV, UPS, electrical or BMS) is above 27 °C.",
    consequence: "Network, CCTV, UPS and switchgear equipment overheats and can shut down.",
    respond: "Within 10 minutes",
    steps: ["Check the room's split AC: status, mode and set point.", "If the unit has failed, prop the door open and bring a portable cooler.", "Raise a work order for the HVAC contractor."],
  },
  "HV-211": {
    cause: "An air handling unit tripped (motor protection, drive fault or a safety).",
    consequence: "No fresh or conditioned air to the rooms it serves.",
    respond: "Within 15 minutes",
    steps: ["Check the AHU's drive and motor protection, and its filters.", "Restart it once the cause is found."],
  },
  "HV-212": {
    cause: "The AHU's supply fan is running but its airflow switch does not prove flow: broken belt, closed damper or a blocked filter.",
    consequence: "The rooms it serves get no air; the coil can freeze up.",
    respond: "Within 15 minutes",
    steps: ["Stop the AHU and send the technician.", "Check the fan, the dampers and the filters."],
  },
  "HV-213": {
    cause: "The AHU runs but its supply air stays well above target: its condensing unit is not cooling.",
    consequence: "The rooms it serves warm up; clinical rooms follow within the hour.",
    respond: "Within 15 minutes",
    steps: ["Check the condensing unit (HV-215) and its power.", "In clinical areas, tell the nurse in charge and watch the room sensors.", "Raise a work order for the HVAC contractor."],
  },
  "HV-214": {
    cause: "The duct smoke detector in the AHU's return air sensed smoke; the AHU stops.",
    consequence: "Possible fire in a room the AHU serves, or smoke being carried through the ducts.",
    respond: "Immediately",
    steps: ["Treat it as a fire alarm: check the fire panel and the rooms the AHU serves.", "Keep the AHU stopped until the cause is found."],
  },
  "HV-215": {
    cause: "An AHU's air-cooled condensing unit reports a fault (high or low pressure, compressor or fan).",
    consequence: "The AHU blows uncooled air; AHU-03 changes over to its standby unit on its own.",
    respond: "Within 15 minutes",
    steps: ["Read the fault on the condensing unit's controller on the roof.", "Check the temperatures of the rooms the AHU serves.", "Call the HVAC contractor."],
  },
  "HV-231": {
    cause: "An exhaust fan tripped on overload.",
    consequence: "Toilets and dirty areas lose extract: smells, and air flows the wrong way between rooms.",
    respond: "Within 1 hour",
    steps: ["Reset the fan at its starter once the cause is found.", "Raise a work order if it trips again."],
  },
  "HV-232": {
    cause: "An exhaust fan is commanded on but its airflow switch does not prove flow.",
    consequence: "No extract from the rooms it serves.",
    respond: "Within 1 hour",
    steps: ["Check the fan's belt or motor, and the duct damper.", "Raise a work order."],
  },
  "HV-241": {
    cause: "An isolation room's CAV box is not getting its supply air: AHU-05 is off or the damper is stuck.",
    consequence: "The room's air changes drop; with the exhaust running it goes more negative, and the room warms.",
    respond: "Within 15 minutes",
    steps: ["Check that AHU-05 is running.", "Check the CAV box damper and its controller."],
  },
  "HV-301": {
    cause: "A split AC reports a fault code: fan motor, sensor or refrigerant pressure.",
    consequence: "That technical room loses cooling and warms up.",
    respond: "Within 30 minutes",
    steps: ["Read the fault code on the unit's controller.", "Watch the room temperature (HV-201) and prop the door open if it climbs.", "Raise a work order quoting the fault code."],
  },
  "HV-311": {
    cause: "The fire interlock stopped this AHU: every AHU and exhaust fan stops on a fire alarm.",
    consequence: "Expected during a fire: no fresh air to the rooms it serves until the fire panel is reset.",
    respond: "No action while the fire incident is active",
    steps: ["It restarts on its own after the fire panel is reset."],
  },
  "HV-401": {
    cause: "A split AC stopped communicating with the BMS.",
    consequence: "Its status is unknown and it cannot be controlled from the BMS.",
    respond: "Within 1 hour",
    steps: ["Check the unit's power and its controller's network link."],
  },
  "HV-411": maintenance("An AHU's pre-filter (G4) is dirty", "Less airflow, and the bag filter behind it loads faster."),
  "HV-412": maintenance("An AHU's bag filter (F9) is dirty", "Less airflow and poorer air quality in the rooms it serves."),

  // ---- lighting
  "LT-301": {
    cause: "A DALI line reports a fault.",
    consequence: "Lights on that line may not respond to switching or dimming.",
    respond: "Today",
    steps: ["Check the DALI power supply and wiring.", "Raise a work order for the electrician."],
  },
  "LT-302": {
    cause: "A DALI line stopped communicating.",
    consequence: "Lights on that line cannot be controlled from the BMS.",
    respond: "Today",
    steps: ["Check the DALI gateway and its power supply."],
  },
  "LT-401": maintenance("A lamp or driver has failed", "Lower light level in that room."),

  // ---- public address
  "PA-201": {
    cause: "The PA system stopped answering.",
    consequence: "No announcements, including emergency codes.",
    respond: "Immediately",
    steps: ["Use phones and runners for emergency codes meanwhile.", "Check the PA server's power and network.", "Call the PA contractor."],
  },
  "PA-301": {
    cause: "A zone amplifier reports a fault.",
    consequence: "That zone may not hear announcements.",
    respond: "Within 1 hour",
    steps: ["Check the amplifier's power.", "Raise a work order."],
  },
  "PA-401": maintenance("A speaker line is open or shorted", "Part of a zone may not hear announcements."),

  // ---- water
  "WT-201": {
    cause: "A tank is at its high-high level.",
    consequence: "The tank may overflow and waste water.",
    respond: "Within 15 minutes",
    steps: ["Check the filling pumps stopped.", "Check the inlet valve and the level switch."],
  },
  "WT-202": {
    cause: "A tank is at its low-low level.",
    consequence: "The building will run out of water soon; pumps protect themselves by stopping.",
    respond: "Immediately",
    steps: ["Check the transfer pumps and the municipal supply.", "Order a water tanker if supply cannot be restored quickly.", "Warn dialysis and theatres."],
  },
  "WT-211": {
    cause: "The duty pump's overload relay tripped.",
    consequence: "The overhead tank stops filling unless the standby pump takes over.",
    respond: "Within 10 minutes",
    steps: ["Check the standby pump is in AUTO and running.", "Inspect the tripped pump before resetting its trip.", "Watch the overhead tank level until it recovers."],
  },
  "WT-212": {
    cause: "A pump reports a fault.",
    consequence: "Less pumping capacity.",
    respond: "Within 15 minutes",
    steps: ["Check the standby pump is in AUTO.", "Raise a work order."],
  },
  "WT-221": {
    cause: "The RO plant stopped on a fault.",
    consequence: "Dialysis water production has stopped.",
    respond: "Immediately",
    steps: ["Tell the dialysis unit.", "Check the RO plant's display and feed water.", "Call the RO contractor."],
  },
  "WT-222": {
    cause: "Product water conductivity is above the dialysis limit.",
    consequence: "Water unsafe for dialysis may reach the machines.",
    respond: "Immediately",
    steps: ["Tell the dialysis team to stop using RO water now.", "Check the RO membranes and the feed water.", "Do not restart dialysis until the water is tested."],
  },
  "WT-301": {
    cause: "A tank is low.",
    consequence: "Less reserve water.",
    respond: "Within 30 minutes",
    steps: ["Check the filling pumps are running.", "Check the municipal supply schedule."],
  },
  "WT-501": {
    cause: "The tank level has been falling steadily and will reach low-low within an hour if the trend continues.",
    consequence: "Below low-low the pumps stop to protect themselves and wards lose water pressure.",
    respond: "Within 30 minutes",
    steps: ["Check that the duty pump is running and the standby is in AUTO.", "Check the municipal supply hours and the inlet valve V-01.", "Look for an unusual draw (a burst, a stuck flush) on the demand trend."],
  },
  "WT-311": {
    cause: "A valve did not reach its commanded position.",
    consequence: "Water may not route as intended.",
    respond: "Within 1 hour",
    steps: ["Check the valve actuator and its power.", "Operate it by hand if needed."],
  },
  "WT-321": {
    cause: "Pressure in the supply line from the overhead tank is low.",
    consequence: "Taps and equipment on upper floors may run dry.",
    respond: "Within 15 minutes",
    steps: ["Check the pumps and the overhead tank level.", "Look for a large leak or an open drain valve."],
  },
  "WT-401": {
    cause: "A tank is high.",
    consequence: "Close to overflowing.",
    respond: "Within 30 minutes",
    steps: ["Check the filling pumps stop at the right level."],
  },
};

export const guideFor = (code?: string): AlarmGuide | undefined => (code ? ALARM_GUIDE[code] : undefined);
