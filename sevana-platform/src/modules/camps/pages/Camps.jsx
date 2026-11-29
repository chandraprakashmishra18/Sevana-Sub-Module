import { useState, useEffect, useMemo } from "react";
import CampFilters from "../components/camps/CampFilters";
import CampGrid from "../components/camps/CampGrid";
import { getAllCamps } from "../services/campService";
import "./Camps.css";

function Camps() {
  const [camps, setCamps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeType, setActiveType] = useState("All");
  const [activeStatus, setActiveStatus] = useState("Upcoming");
  const [activeBeneficiary, setActiveBeneficiary] = useState("All");
  const [searchTerm, setSearchTerm] = useState("");
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let isMounted = true;
    getAllCamps().then((data) => {
      if (isMounted) {
        setCamps(data);
        setLoading(false);
      }
    }).catch((requestError) => { if (isMounted) { setError(requestError.message || "Unable to load camps."); setLoading(false); } });

    return () => {
      isMounted = false;
    };
  }, [retryKey]);

  const retry = () => {
    setError("");
    setLoading(true);
    setRetryKey((value) => value + 1);
  };

  const filteredCamps = useMemo(() => {
    return camps.filter((camp) => {
      const matchesType = activeType === "All" || camp.type === activeType;
      const matchesStatus = camp.status === activeStatus.toLowerCase();
      const matchesBeneficiary =
        activeBeneficiary === "All" || camp.targetBeneficiary === activeBeneficiary;
      const matchesSearch =
        camp.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        camp.location.toLowerCase().includes(searchTerm.toLowerCase());

      return matchesType && matchesStatus && matchesBeneficiary && matchesSearch;
    });
  }, [camps, activeType, activeStatus, activeBeneficiary, searchTerm]);

  return (
    <section className="camps-page">
      <div className="container">
        <div className="camps-page__header">
          <h1>All Camps</h1>
          <p>Browse medical and educational camps organized by verified NGOs, schools, and NSS/NCC units.</p>
        </div>

        <CampFilters
          activeType={activeType}
          onTypeChange={setActiveType}
          activeStatus={activeStatus}
          onStatusChange={setActiveStatus}
          activeBeneficiary={activeBeneficiary}
          onBeneficiaryChange={setActiveBeneficiary}
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
        />

        {loading ? (
          <p className="camps-page__loading">Loading camps...</p>
        ) : error ? (
          <div className="camps-page__loading" role="alert"><p>Camp data is unavailable because the Sevana API could not be reached.</p><button type="button" className="btn btn--outline btn--md" onClick={retry}>Try again</button></div>
        ) : (
          <CampGrid camps={filteredCamps} />
        )}
      </div>
    </section>
  );
}

export default Camps;
