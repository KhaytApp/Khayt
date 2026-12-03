'use strict';
(function (global) {

/**
 * THE SNAPMAKER U1'S OWN IDENTITY, for a file converted to it without the
 * slicer installed to read it from (the Mac's library Convert runs this engine
 * in JavaScriptCore, where lib/orca-db.js is not there). Ported from
 * bedready.io #137 and #138 (Nov 26), Turki's Business Card report (Nov 30):
 *
 *   machine   the U1's hardware identity, bedready's U1 identity keys:
 *             Snapmaker Orca 2.4.2's own machine G-code (start, end, tool
 *             change and the rest) and limits, from "Snapmaker U1 (0.4
 *             nozzle)" resolved through fdm_U1 (2.4.2, what users run; the start
 *             adds a nozzle clean), its nozzles, extruder offsets
 *             and clearances, retraction and wipe, bed, and
 *             single_extruder_multi_material 0 (four real heads, not one head
 *             fed by an AMS: kept at a Bambu source's 1, Snapmaker Orca
 *             refuses ooze prevention, exit 205). A Bambu file kept the X1's.
 *   upwardCompatibleMachine
 *             the U1 preset's own list (empty).
 *   flush     the U1 reference's purge matrix and vector: the volume for a
 *             pair of filaments the converted file has no value for.
 *   idle      how the U1 parks the heads that are not printing (ooze
 *             prevention on, standby -150, idle 0). A single-nozzle source's
 *             0 / -5 are its slicer's defaults, not a choice: they left three
 *             parked heads hot and the 2.4.1 tool change's preheat off.
 *
 * GENERATED from lib/hueforge-u1-template.json, which holds the same values in
 * the whole U1 project: test/mf-convert-u1-identity.test.js holds the two
 * equal, so updating the template's G-code means regenerating this.
 */
const U1_IDENTITY = {
  "machine": {
    "bed_custom_model": "",
    "bed_custom_texture": "",
    "bed_exclude_area": [
      "0x0"
    ],
    "before_layer_change_gcode": ";BEFORE_LAYER_CHANGE\n;[layer_z]\nG92 E0\nTIMELAPSE_TAKE_FRAME\nDEFECT_DETECTION_DETECT",
    "change_extrusion_role_gcode": "",
    "change_filament_gcode": ";===== date: 20261003 =====================\n; Change Tool[previous_extruder] -> Tool[next_extruder] (layer [layer_num])\n; max_layer_z [max_layer_z]\n; max_print_height [max_print_height]\n; print_sequence [print_sequence]\n\n{\nlocal move_z = 1.5;\nlocal max_speed_toolchange = 350.0;\nlocal wait_for_extruder_temp = true;\nposition[2] = position[2] + 2.0;\nlocal speed_toolchange = max_speed_toolchange;\n\nif travel_speed < max_speed_toolchange then\n      speed_toolchange = travel_speed;\nendif\n\nif print_sequence == \"by object\" then\n\n    move_z = max_print_height;\n    if max_layer_z < ((max_print_height - z_offset) - 2) then\n        move_z = z_offset + min(((max_layer_z - z_offset) + 2), max_print_height);\n    endif\n\n\"G90\nG1 Z\" + move_z + \" F600\n\";\n\nelse\n\n\"G91\nG1 Z\" + move_z + \" F600\nG90\n\";\n\nendif\n\"G1 F\" + (speed_toolchange * 60) + \"\n\";\nif wait_for_extruder_temp and not((layer_num < 0) and (next_extruder == initial_tool)) then\n      \"\n\";\n      \"; \" + layer_num + \"\n\";\n      if layer_num == 0 then\n            \"M109 S\" + first_layer_temperature[next_extruder] + \" T\" + next_extruder + \"\n\";\n      else\n            \"M109 S\" + temperature[next_extruder] + \" T\" + next_extruder + \"\n\";\n      endif\nendif\n\"M400\" + \"\n\";\n\"T\" + next_extruder + \"\n\";\nif filament_type[next_extruder] == \"PVA\" then\n\"SET_VELOCITY_LIMIT ACCEL=3000\n\";\nelse\nendif\nif previous_extruder != next_extruder and initial_extruder != next_extruder then\n\"SM_PRINT_PREEXTRUDE_FILAMENT INDEX=\" + next_extruder + \"\n\";\nendif\n\"G90\n\";\n}",
    "emit_machine_limits_to_gcode": "1",
    "extruder_clearance_height_to_lid": "140",
    "extruder_clearance_height_to_rod": "27.5",
    "extruder_clearance_radius": "72.5",
    "extruder_offset": [
      "0x0",
      "0x0",
      "0x0",
      "0x0"
    ],
    "gcode_flavor": "klipper",
    "layer_change_gcode": ";AFTER_LAYER_CHANGE\n;[layer_z]\nSET_PRINT_STATS_INFO TOTAL_LAYER={total_layer_count} CURRENT_LAYER={layer_num+1}",
    "machine_end_gcode": ";===== date: 20261003 =====================\n; layer [layer_num]\n; max_layer_z [max_layer_z]\n; print_sequence [print_sequence]\n\n{if print_sequence == \"by object\"}\n{\nlocal move_z = 0.0;\nmove_z = max_print_height;\n\nif max_layer_z < ((max_print_height - z_offset) - 2) then\n    move_z = z_offset + min(((max_layer_z - z_offset) + 2), max_print_height);\nendif\n}\n\nG91\nG1 X2 Y2 Z1 F24000\nG90\nG1 Z{move_z} F600\n{endif}\n\nPRINT_END\nTIMELAPSE_STOP",
    "machine_load_filament_time": "0",
    "machine_max_acceleration_e": [
      "5000",
      "5000"
    ],
    "machine_max_acceleration_extruding": [
      "20000",
      "20000"
    ],
    "machine_max_acceleration_retracting": [
      "5000",
      "5000"
    ],
    "machine_max_acceleration_travel": [
      "20000",
      "20000"
    ],
    "machine_max_acceleration_x": [
      "20000",
      "20000"
    ],
    "machine_max_acceleration_y": [
      "20000",
      "20000"
    ],
    "machine_max_acceleration_z": [
      "500",
      "200"
    ],
    "machine_max_jerk_e": [
      "2.5",
      "2.5"
    ],
    "machine_max_jerk_x": [
      "9",
      "9"
    ],
    "machine_max_jerk_y": [
      "9",
      "9"
    ],
    "machine_max_jerk_z": [
      "3",
      "0.4"
    ],
    "machine_max_junction_deviation": [
      "0",
      "0"
    ],
    "machine_max_speed_e": [
      "30",
      "25"
    ],
    "machine_max_speed_x": [
      "500",
      "200"
    ],
    "machine_max_speed_y": [
      "500",
      "200"
    ],
    "machine_max_speed_z": [
      "20",
      "12"
    ],
    "machine_min_extruding_rate": [
      "0",
      "0"
    ],
    "machine_min_travel_rate": [
      "0",
      "0"
    ],
    "machine_pause_gcode": "M600",
    "machine_start_gcode": ";===== date: 20260128 =====================\n\nPRINT_START\nDEFECT_DETECTION_START\nSET_PRINT_STATS_INFO TOTAL_LAYER={total_layer_count} CURRENT_LAYER=0\nTIMELAPSE_START\nM140 S{bed_temperature_initial_layer_single}\nM104 T{initial_extruder} S140\nM204 S10000\n{if chamber_cooling_mode==0}\n; 保温\nSET_PURIFIER_MODE MODE=3 DESIRE_TEMP=45 FAN_SPEED=0.6 DELAY_OFF=600\n{elsif chamber_cooling_mode==2}\n; 强冷\nSET_PURIFIER_MODE MODE=1 DESIRE_TEMP=42 ALARM_TEMP=48 FAN_SPEED=0.6 DELAY_OFF=0\n{else}\n; 弱冷\nSET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.6 DELAY_OFF=0\n\n{endif}                                                                                                                                                       \nG28 X Y\nDEFECT_DETECT_NOODLE_FIRST\n;===== 床面异物检测 ========\nT{initial_extruder}\nG90\nDEFECT_DETECTION_DETECT_BED\n;===== 取放头检测 =================\nSM_PRINT_CHECK_SWITCH_EXTRUDER\n\n;===== 自动进料 & 挤出流量 & 预挤出 ======================\nSM_PRINT_EXTRUDER_PREHEAT EXTRUDER=1 TEMP=140\nSM_PRINT_AUTO_FEED EXTRUDER=0\nSM_PRINT_FLOW_CALIBRATE EXTRUDER=0\nSM_PRINT_EXTRUDER_PREHEAT EXTRUDER=2 TEMP=140\nSM_PRINT_AUTO_FEED EXTRUDER=1\nSM_PRINT_FLOW_CALIBRATE EXTRUDER=1\nSM_PRINT_EXTRUDER_PREHEAT EXTRUDER=3 TEMP=140\nSM_PRINT_AUTO_FEED EXTRUDER=2\nSM_PRINT_FLOW_CALIBRATE EXTRUDER=2\nSM_PRINT_AUTO_FEED EXTRUDER=3\nSM_PRINT_FLOW_CALIBRATE EXTRUDER=3\nM104 S0 T0 A0\nM104 S0 T1 A0\nM104 S0 T2 A0\nM104 S0 T3 A0\n\n;==== 预挤出耗材 =====\nM104 T{initial_extruder} S{nozzle_temperature[initial_extruder]}\nT{initial_extruder}\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder]}\nSM_PRINT_PREEXTRUDE_FILAMENT INDEX={initial_extruder}\nG1 E-2 F1200\nM104 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 60}\n\n;===== 粗回零 =================\nT{initial_extruder}\nM106 S255\nM106 P2 S0\nMOVE_TO_DISCARD_FILAMENT_POSITION\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 60}\nROUGHLY_CLEAN_NOZZLE_WITH_DISCARD\n{if nozzle_temperature[initial_extruder] < 265}\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 90}\n{else}\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 100}\n{endif}\nROUGHLY_CLEAN_NOZZLE_WITH_DISCARD\nMOVE_TO_XY_IDLE_POSITION_EXTRUDER\nM107\nG28 Z I140 J140\n\n;===== 检测钢板 =================\nM107\nDETECT_BED_PLATE\n\n;===== 深度清洁喷嘴 =================\nM106 S255\nG90\nG0 Z5 F10000\nMOVE_TO_DISCARD_FILAMENT_POSITION\nM109 S{nozzle_temperature[initial_extruder] - 60}\nROUGHLY_CLEAN_NOZZLE\nMOVE_TO_XY_IDLE_POSITION_EXTRUDER\nFINELY_CLEAN_NOZZLE_STAGE_1\n{if nozzle_temperature[initial_extruder] < 265}\nM104 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 90}\n{else}\nM104 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 100}\n{endif}\nG0 Z5 F10000\nMOVE_TO_DISCARD_FILAMENT_POSITION\nROUGHLY_CLEAN_NOZZLE\nMOVE_TO_XY_IDLE_POSITION_EXTRUDER\nFINELY_CLEAN_NOZZLE_STAGE_2\n\n;===== 精回零 =================\nM106 S255\n{if nozzle_temperature[initial_extruder] < 265}\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 90}\n{else}\nM109 T{initial_extruder} S{nozzle_temperature[initial_extruder] - 100}\n{endif}\nM190 S{bed_temperature_initial_layer_single}\nM107 P2\nG90\nG0 Z5 F10000\nWAIT_CHAMBER_TEMP TIMEOUT=180\nM107\n{if curr_bed_type==\"High Temp Plate\"}                                                                                                                                                                                                               \nG28 Z Z_OFFSET -0.07                                                                                                                                                                                                                                    \n{elsif curr_bed_type==\"Graphic Effect Plate\"}                                                                                                                                                                                                          \nG28 Z Z_OFFSET -0.07                                                                                                                                                                                                                                     \n{else}                                                                                                                                                                                                               \nG28 Z                                                                                                                                                                                                                                                                                                                                                                                                                                                                          \n{endif} \n\n\n;===== 热床调平 =================\nM107\n{if curr_bed_type==\"High Temp Plate\"}                                                                                                                                                                                                               \nBED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=-0.07                                                                                                                                                                                                                                  \n{elsif curr_bed_type==\"Graphic Effect Plate\"}                                                                                                                                                                                                          \nBED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=-0.07                                                                                                                                                                                                                                    \n{else}                                                                                                                                                                                                               \nBED_MESH_CALIBRATE PROBE_COUNT=11,11                                                                                                                                                                                                                                                                                                                                                                                                                                                                         \n{endif} \n\n\n;===== 画起始线 =================\nG90\nG1 Z1.5\nG0 X85 Y1 Z2 F18000\nM109 S{nozzle_temperature_initial_layer[initial_extruder]}\nG1 Z0.2\nM83\nG1 X185 E15 F360\nG1 Z1.5\n\nG90\nM106 S0",
    "machine_tool_change_time": "5",
    "machine_unload_filament_time": "0",
    "nozzle_diameter": [
      "0.4",
      "0.4",
      "0.4",
      "0.4"
    ],
    "nozzle_height": "2.5",
    "nozzle_hrc": "0",
    "nozzle_temperature_range_high": [
      "240",
      "240",
      "240",
      "240"
    ],
    "nozzle_temperature_range_low": [
      "190",
      "190",
      "190",
      "190"
    ],
    "nozzle_type": "stainless_steel",
    "nozzle_volume": "143",
    "printable_area": [
      "0.5x1",
      "270.5x1",
      "270.5x271",
      "0.5x271"
    ],
    "printable_height": "270.05",
    "printer_notes": "",
    "printer_structure": "undefine",
    "printer_technology": "FFF",
    "printer_variant": "0.4",
    "printing_by_object_gcode": "",
    "retraction_length": [
      "1.5",
      "1.5",
      "1.5",
      "1.5"
    ],
    "retraction_minimum_travel": [
      "1",
      "1",
      "1",
      "1"
    ],
    "single_extruder_multi_material": "0",
    "single_extruder_multi_material_priming": "0",
    "template_custom_gcode": "",
    "time_lapse_gcode": "",
    "wipe_distance": [
      "2",
      "2",
      "2",
      "2"
    ]
  },
  "upwardCompatibleMachine": [],
  "idle": {
    "ooze_prevention": "1",
    "standby_temperature_delta": "-150",
    "idle_temperature": [
      "0",
      "0",
      "0",
      "0"
    ]
  },
  "flush": {
    "matrix": [
      "0",
      "492",
      "368",
      "233",
      "280",
      "280",
      "280",
      "377",
      "0",
      "681",
      "239",
      "280",
      "280",
      "280",
      "439",
      "395",
      "0",
      "276",
      "280",
      "280",
      "280",
      "551",
      "601",
      "765",
      "0",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "0",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "0",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "280",
      "0"
    ],
    "vector": [
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140",
      "140"
    ]
  }
};

const api = { U1_IDENTITY };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (global) global.KhaytU1Identity = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
